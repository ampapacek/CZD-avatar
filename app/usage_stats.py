"""Reading and counting the usage events (see docs/analytics.md).

`scripts/usage_report.py` reads the event files through it, and
`app.api.admin_stats` gets the numbers of the admin statistics from
`build_stats`.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from app.accounts import quota_day
from app.analytics import SCHEMA_VERSION, parse_timestamp

logger = logging.getLogger(__name__)

Event = dict[str, Any]

PERIODS = (7, 30, 90)
TOP_MODELS = 7
CACHE_SECONDS = 60.0

# All that `build_stats` reads. The other fields, the browser and session ids
# among them, are dropped as soon as a line is read.
STATS_FIELDS = (
    "event", "source", "operation", "status", "wp_id", "provider", "requested_model",
    "prompt_kind", "prompt_id", "cache_hit", "is_follow_up",
    "is_prepared_question", "is_default_question",
    "estimated_total_input_tokens", "answer_tokens_estimated",
    "input_tokens", "input_tokens_estimated", "output_tokens", "output_tokens_estimated", "cost", "key_source",
)


def iter_events(paths: Iterable[Path]) -> Iterator[Event | None]:
    """The events of the files; None for each malformed or unknown-schema line
    and for each file that cannot be read."""

    for path in paths:
        try:
            with path.open(encoding="utf-8", errors="replace") as lines:
                for line in lines:
                    try:
                        event = json.loads(line)
                    except ValueError:
                        yield None
                        continue
                    known = isinstance(event, dict) and event.get("schema_version") == SCHEMA_VERSION
                    yield event if known and event.get("event") else None
        except OSError as exc:
            logger.warning("Cannot read usage events from %s: %s", path, exc)
            yield None


def load_events(paths: Iterable[Path]) -> tuple[list[Event], int]:
    """The valid events and how many lines (or unreadable files) were skipped."""

    events: list[Event] = []
    skipped = 0
    for event in iter_events(paths):
        if event is None:
            skipped += 1
        else:
            events.append(event)
    return events, skipped


def event_day(event: Event) -> str:
    """The Prague calendar day of an event, as in the daily request counts of
    the accounts; "" without a valid time."""

    timestamp = parse_timestamp(event.get("ts"))
    return quota_day(timestamp) if timestamp else ""


class RecentEvents:
    """The events the statistics need, read from the files at most once a minute."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._directory: Path | None = None
        self._loaded_at = 0.0
        self._events: list[Event] = []

    def get(self, directory: Path, today: date) -> list[Event]:
        # Under the lock, so that parallel requests read the files once.
        with self._lock:
            if self._directory != directory or time.monotonic() - self._loaded_at >= CACHE_SECONDS:
                self._events = self._load(directory, today)
                self._directory = directory
                self._loaded_at = time.monotonic()
            return self._events

    @staticmethod
    def _load(directory: Path, today: date) -> list[Event]:
        first = today - timedelta(days=2 * max(PERIODS) - 1)
        # The files are split by UTC month, and a Prague day starts the UTC day before.
        oldest_file = f"usage-{first - timedelta(days=1):%Y-%m}.jsonl"
        paths = sorted(path for path in directory.glob("usage-*.jsonl") if path.name >= oldest_file)
        return [
            {**{name: event[name] for name in STATS_FIELDS if name in event}, "day": event_day(event)}
            for event in iter_events(paths)
            if event is not None and event["event"] in ("turn", "upstream_call")
        ]


def _is_question(event: Event) -> bool:
    return event["event"] == "turn" and event.get("operation") == "chat"


def _is_call(event: Event) -> bool:
    return event["event"] == "upstream_call"


def _call_tokens(call: Event) -> int:
    """The provider's own counts where it sent them, otherwise the estimates."""

    total = 0
    for name in ("input_tokens", "output_tokens"):
        count = call.get(name)
        total += (call.get(f"{name}_estimated") or 0) if count is None else count
    return total


def _cost(calls: list[Event]) -> float | None:
    return round(sum(call["cost"] for call in calls), 6) if calls else None


def _totals(events: list[Event]) -> dict[str, Any]:
    questions = [event for event in events if _is_question(event)]
    hits = [event for event in questions if event.get("cache_hit")]
    calls = [event for event in events if _is_call(event)]
    paid = [call for call in calls if call.get("cost") is not None]
    paid_tokens = sum(_call_tokens(call) for call in calls)
    cached_tokens = sum(
        (hit.get("estimated_total_input_tokens") or 0) + (hit.get("answer_tokens_estimated") or 0) for hit in hits
    )
    return {
        "questions": len(questions),
        "cached": len(hits),
        "follow_ups": sum(bool(event.get("is_follow_up")) for event in questions),
        "failed": sum(event.get("status") == "error" for event in questions),
        "tokens": paid_tokens + cached_tokens,
        "tokens_without_cache": paid_tokens,
        "cost": _cost(paid),
        # The part of the cost that the users paid with their own API keys.
        "cost_own_keys": _cost([call for call in paid if call.get("key_source") == "browser"]),
    }


def _question_kinds(events: list[Event]) -> dict[str, int]:
    """Where the questions come from. Without follow-ups, which are almost
    always the user's own text."""

    kinds = Counter(
        "first" if event.get("is_default_question") else "prepared" if event.get("is_prepared_question") else "own"
        for event in events
        if _is_question(event) and not event.get("is_follow_up")
    )
    return {kind: kinds[kind] for kind in ("first", "prepared", "own")}


def _rows(events: list[Event], *fields: str) -> list[tuple[tuple[Any, ...], list[Event]]]:
    """Questions and calls grouped by the fields, most questions first."""

    groups: dict[tuple[Any, ...], list[Event]] = defaultdict(list)
    for event in events:
        if _is_question(event) or _is_call(event):
            groups[tuple(event.get(field) for field in fields)].append(event)
    return sorted(groups.items(), key=lambda item: (-sum(map(_is_question, item[1])), str(item[0])))


def _count_rows(values: Iterable[str | None]) -> list[dict[str, Any]]:
    counts = sorted(Counter(values).items(), key=lambda item: (-item[1], str(item[0])))
    return [{"id": value, "questions": count} for value, count in counts]


def build_stats(
    events: list[Event], *, today: date, days: int, provider: str | None = None, app_only: bool = True
) -> dict[str, Any]:
    """The numbers of the last ``days`` days, today included, and the totals of
    the same number of days before them."""

    first = today - timedelta(days=days - 1)
    day_list = [(first + timedelta(days=offset)).isoformat() for offset in range(days)]
    previous_from = (first - timedelta(days=days)).isoformat()
    previous_to = (first - timedelta(days=1)).isoformat()

    def shown(event: Event) -> bool:
        return not app_only or event.get("source") == "ui"

    def matches_provider(event: Event) -> bool:
        return provider is None or event.get("provider") == provider

    def totals(period: list[Event]) -> dict[str, Any]:
        selected = [event for event in period if shown(event)]
        matching = [event for event in selected if matches_provider(event)]
        return {
            **_totals(matching),
            "question_kinds": _question_kinds(matching),
            # Whatever the source filter, so that it can be shown next to the questions from the app.
            "cache_warming": sum(
                _is_question(event) and event.get("source") == "cache_warming" and matches_provider(event)
                for event in period
            ),
            # A retrieval-only request calls no provider, so it has no number under a provider filter.
            "retrieval_only": None if provider is not None else sum(
                event["event"] == "turn" and event.get("operation") == "retrieve_only" for event in selected
            ),
        }

    current = [event for event in events if day_list[0] <= event["day"] <= day_list[-1]]
    previous = [event for event in events if previous_from <= event["day"] <= previous_to]
    current_totals, previous_totals = totals(current), totals(previous)
    # Whether costs were recorded does not depend on the filters. A recorded
    # call has the field also when the provider reported no cost.
    recorded_days = [event["day"] for event in current if _is_call(event) and "cost" in event]
    unrecorded = any(_is_call(event) and "cost" not in event for event in current)
    current_totals["cost_since"] = min(recorded_days) if unrecorded and recorded_days else None
    if any(_is_call(event) and "cost" not in event for event in previous):
        previous_totals["cost"] = previous_totals["cost_own_keys"] = None

    in_source = [event for event in current if shown(event)]
    selected = [event for event in in_source if matches_provider(event)]
    questions = [event for event in selected if _is_question(event)]
    per_day: dict[str, Counter[str]] = defaultdict(Counter)
    for event in questions:
        per_day[event["day"]][str(event.get("wp_id"))] += 1
    models = _rows(selected, "provider", "requested_model")
    other_models = [event for _, group in models[TOP_MODELS:] for event in group]
    return {
        "days": days,
        "provider": provider,
        "current": {"from": day_list[0], "to": day_list[-1], **current_totals},
        "previous": {"from": previous_from, "to": previous_to, **previous_totals},
        "by_day": [{"day": day, "questions": per_day[day].total(), "wps": dict(per_day[day])} for day in day_list],
        "wps": _count_rows(str(event.get("wp_id")) for event in questions),
        "providers": [{"id": key, **_totals(group)} for (key,), group in _rows(selected, "provider")],
        "models": [
            {"provider": key, "model": model, **_totals(group)} for (key, model), group in models[:TOP_MODELS]
        ],
        "other_models": {"models": len(models) - TOP_MODELS, **_totals(other_models)} if other_models else None,
        # The users' own prompts are one row, with the id None.
        "prompts": _count_rows(
            None if event.get("prompt_kind") == "custom" else event.get("prompt_id") for event in questions
        ),
        # For the provider filter, so not narrowed by it.
        "used_providers": sorted({event["provider"] for event in in_source if event.get("provider")}),
    }
