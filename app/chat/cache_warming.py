"""Warming the answer cache: building the requests and running them.

Shared by scripts/warm_cache.py, which runs the requests against the app over
HTTP, and the admin Cache dialog, which runs them inside the app. Both build
the same request bodies, so both fill the entries visitors hit.

Requests are built the way the browser builds them with its default settings:
the WP's default collection (or another collection of the WP, or "Bez zdrojů"),
the model's context window, the profile's prompts and, when the profile applies
a query transform automatically, its default action: the transform runs first
(through /query-transform, which caches and here pins it) and its query goes
into the request as the browser puts it there. A visitor who changed a setting (or uses a profile saved only in their
browser) asks a different request and is not served the warmed answer.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Callable, Generator, Iterable, Iterator
from contextlib import closing
from dataclasses import dataclass
from typing import Any

from app.chat.answer_cache import NO_SOURCES_COLLECTION, AnswerCache

logger = logging.getLogger(__name__)

MAX_CONCURRENCY = 20
# Failures a run keeps for display; the count covers all of them.
MAX_RUN_ERRORS = 50

GENERATED = "vygenerováno"
CACHED = "v mezipaměti"

Fetch = Callable[[str, dict[str, str]], Any]
Stream = Callable[[dict[str, Any]], Generator[str, None, None]]
# Runs a /query-transform request body; returns the response JSON or raises.
Transform = Callable[[dict[str, Any]], dict[str, Any]]


@dataclass
class Job:
    wp_id: str
    profile_id: str
    model: str
    question: str
    body: dict[str, Any]
    # The /query-transform body to run before the answer, when the profile
    # transforms the query automatically.
    transform: dict[str, Any] | None = None

    def label(self) -> str:
        suffix = f" · úprava dotazu {self.transform['action_id']}" if self.transform else ""
        return f"{self.wp_id} · {self.profile_id} · {self.model or 'výchozí model'}{suffix} · {self.question}"


def builtin_profiles(wp: dict[str, Any]) -> list[dict[str, Any]]:
    return [{**preset, "wp_id": wp["id"]} for preset in wp.get("builtin_prompts") or []]


def default_profile_id(wp: dict[str, Any]) -> str:
    builtins = builtin_profiles(wp)
    return wp.get("default_prompt_id") or (builtins[0]["id"] if builtins else "")


def select_profiles(wp: dict[str, Any], shared: list[dict[str, Any]], wanted: Iterable[str]) -> list[dict[str, Any]]:
    """The WP's profiles named by ``wanted``: default, builtin, shared, all or ids."""

    builtins = builtin_profiles(wp)
    shared = [preset for preset in shared if preset.get("wp_id") == wp["id"]]
    by_id = {preset["id"]: preset for preset in builtins + shared}
    selected: dict[str, dict[str, Any]] = {}
    for name in wanted:
        if name == "default":
            ids = [default_profile_id(wp)]
        elif name == "builtin":
            ids = [preset["id"] for preset in builtins]
        elif name == "shared":
            ids = [preset["id"] for preset in shared]
        elif name == "all":
            ids = list(by_id)
        else:
            ids = [name]
        for profile_id in ids:
            if profile_id in by_id:
                selected.setdefault(profile_id, by_id[profile_id])
    return list(selected.values())


def provider_config(app_settings: dict[str, Any], provider_id: str | None) -> dict[str, Any]:
    providers = app_settings.get("llm_providers") or []
    wanted = provider_id or app_settings.get("llm_provider")
    for provider in providers:
        if provider.get("id") == wanted:
            return provider
    raise ValueError(f"Neznámý poskytovatel {wanted!r}; dostupní: {', '.join(p.get('id', '') for p in providers)}")


def wp_default_collection(wp: dict[str, Any]) -> dict[str, Any] | None:
    """As wpDefaultCollectionKey in frontend/app/wp-select.js: the WP's default collection payload."""

    collections = wp.get("collections") or []
    preferred = next((c for c in collections if c.get("id") == wp.get("default_collection_id")), None)
    return preferred or (collections[0] if collections else None)


def wp_collection(wp: dict[str, Any], collection: str) -> dict[str, Any] | None:
    """The WP's collection payload with this id (as the cache dialog and
    scripts/warm_cache.py name it: the retriever's own collection id, or the
    configured id of a collection on a retriever that is one corpus)."""

    return next(
        (c for c in wp.get("collections") or [] if collection in (c.get("collection"), c.get("id"))),
        None,
    )


def model_context_window(app_settings: dict[str, Any], provider: dict[str, Any], model: str) -> int:
    """As selectedModelContextWindow in frontend/app/token-budget-fields.js, falling back to the
    server default."""

    windows = provider.get("model_context_windows") or {}
    for value in (windows.get(model), provider.get("default_context_window_tokens")):
        if isinstance(value, (int, float)) and value >= 1024:
            return int(value)
    return int(app_settings["token_budget_defaults"]["context_window_tokens"])


def request_body(
    app_settings: dict[str, Any],
    wp: dict[str, Any],
    profile: dict[str, Any],
    provider: dict[str, Any],
    model: str,
    question: str,
    admin_password: str | None,
    collection: str = "",
) -> dict[str, Any]:
    """The first-turn body the browser sends with its default settings.

    Fields the browser fills from server defaults are left out: the server
    resolves them to the same values for the cache key. ``collection`` is a
    collection of the WP (see ``wp_collection``), NO_SOURCES_COLLECTION, or
    empty for the WP's default.
    """

    model = model or provider.get("default_model") or ""
    use_sources = collection != NO_SOURCES_COLLECTION
    chosen = (wp_collection(wp, collection) if collection and use_sources else None) or wp_default_collection(wp) or {}
    return {
        "question": question,
        "wp_id": wp["id"],
        "prompt_preset_id": profile["id"],
        "placeholder_defs": profile.get("placeholders") or {},
        "system_prompt": profile.get("system_prompt") or None,
        "user_prompt_template": profile.get("user_prompt_template") or None,
        "conversation_history": [],
        "context_window_tokens": model_context_window(app_settings, provider, model),
        "model": model,
        "llm_provider": provider["id"],
        # Models that are not public need the shared password, as in the browser.
        "admin_password": admin_password or None,
        # The options are left to the retriever's defaults, which the browser
        # shows and sends; the browser never sends a reranker.
        "retrieval": {
            "retriever": chosen.get("retriever"),
            "collection": chosen.get("collection"),
            "top_k": app_settings["retrieval"]["top_k"],
            "rerank": {"enabled": False},
        },
        # As buildRequestPayload: the collection selector carries the mode.
        "use_sources": use_sources,
    }


def auto_transform_action(profile: dict[str, Any]) -> dict[str, Any] | None:
    """As pendingAutomaticQueryTransform in frontend/app/query-transform.js on a fresh question: the
    action the browser runs before the answer, or None."""

    config = profile.get("query_transform")
    if not isinstance(config, dict) or config.get("enabled") is not True or config.get("auto_apply") is False:
        return None
    actions = [
        action
        for action in config.get("actions") or []
        if isinstance(action, dict)
        and str(action.get("id") or "").strip()
        and str(action.get("description") or "").strip()
        and str(action.get("type") or "").lower() in {"lindat", "llm"}
    ]
    if not actions:
        return None
    default = str(config.get("default_action") or "")
    return next((action for action in actions if str(action["id"]) == default), actions[0])


def transform_needed(body: dict[str, Any], action: dict[str, Any]) -> bool:
    """As queryTransformNeeded in frontend/source-mode.js: without retrieval
    ("Bez zdrojů" or top_k 0) a transform that only changes the search query
    is skipped. The answer key leaves an unused query out, so the entry is the
    same either way."""

    retrieves = body.get("use_sources") is not False and (body.get("retrieval") or {}).get("top_k") != 0
    return retrieves or bool(action.get("use_transformed_for_answer"))


def transform_body(body: dict[str, Any], action: dict[str, Any]) -> dict[str, Any]:
    """The /query-transform body the browser sends for this chat request
    (executeQueryTransformRow in frontend/app/query-transform.js)."""

    return {
        "question": body["question"],
        "wp_id": body["wp_id"],
        "prompt_preset_id": body["prompt_preset_id"],
        "action_id": action["id"],
        "action": action,
        "instruction": "" if str(action.get("type") or "").lower() == "llm" else None,
        "model": body["model"],
        "llm_provider": body["llm_provider"],
        "admin_password": body.get("admin_password"),
    }


def with_transformed_query(job: Job, transformed: str) -> dict[str, Any]:
    """The chat body with the transformed query, as activeQueryTransformPayload
    in frontend/app/query-transform.js adds it (the analytics-only fields are left out)."""

    if not job.transform:
        return job.body
    return {
        **job.body,
        "retrieval_query": transformed.strip(),
        "use_retrieval_query_for_answer": bool(job.transform["action"].get("use_transformed_for_answer")),
    }


def check_collection(wps: list[dict[str, Any]], collection: str) -> None:
    """A collection other than the default and "Bez zdrojů" belongs to one WP."""

    if not collection or collection == NO_SOURCES_COLLECTION:
        return
    if len(wps) != 1:
        raise ValueError("Kolekci lze vybrat jen pro jedno WP.")
    if wp_collection(wps[0], collection) is None:
        raise ValueError(f"WP {wps[0]['id']} nemá kolekci {collection!r}.")


def interleave_by_model(jobs: list[Job]) -> list[Job]:
    """Round-robin over the models (A1, B1, A2, B2, …), keeping each model's
    order, so parallel requests go to different models where possible."""

    by_model: dict[str, list[Job]] = {}
    for job in jobs:
        by_model.setdefault(job.model, []).append(job)
    queues = list(by_model.values())
    return [queue[index] for index in range(max(map(len, queues), default=0)) for queue in queues if index < len(queue)]


def build_jobs(fetch: Fetch, options: dict[str, Any], admin_password: str | None) -> list[Job]:
    """Every request the options ask for, interleaved by model.

    ``options`` holds ``wp`` (ids or "all"), ``questions`` ("prepared" or a
    list of questions), ``profile`` (see select_profiles), ``provider``,
    ``model`` (none means the provider's default model) and, optionally,
    ``collection`` (see request_body; a specific one needs a single WP). ``fetch`` reads the
    app's /settings, /prompt-presets and /questions. Raises ValueError for an
    unknown WP or provider.
    """

    app_settings = fetch("/settings", {})
    shared = fetch("/prompt-presets", {})
    wps = app_settings["wps"]
    wanted_wps = options["wp"]
    if "all" not in wanted_wps:
        known = {wp["id"] for wp in wps}
        unknown = [wp_id for wp_id in wanted_wps if wp_id not in known]
        if unknown:
            raise ValueError(f"Neznámé WP: {', '.join(unknown)}; dostupné: {', '.join(sorted(known))}")
        wps = [wp for wp in wps if wp["id"] in wanted_wps]
    collection = options.get("collection") or ""
    check_collection(wps, collection)
    provider = provider_config(app_settings, options["provider"])
    models = options["model"] or [provider.get("default_model") or ""]
    jobs: list[Job] = []
    for wp in wps:
        profiles = select_profiles(wp, shared, options["profile"])
        if not profiles:
            logger.warning("%s: žádný vybraný profil", wp["id"])
            continue
        if options["questions"] == "prepared":
            questions = list(fetch("/questions", {"wp_id": wp["id"]})["questions"])
        else:
            questions = [question.strip() for question in options["questions"] if question.strip()]
        for profile in profiles:
            for model in models:
                for question in questions:
                    body = request_body(app_settings, wp, profile, provider, model, question, admin_password, collection)
                    action = auto_transform_action(profile)
                    transform = transform_body(body, action) if action and transform_needed(body, action) else None
                    jobs.append(Job(wp["id"], profile["id"], body["model"], question, body, transform))
    return interleave_by_model(jobs)


def sse_events(lines: Iterable[str]) -> Iterator[tuple[str, dict[str, Any]]]:
    name, data = "", []
    for line in lines:
        if line.startswith("event: "):
            name = line.removeprefix("event: ")
        elif line.startswith("data: "):
            data.append(line.removeprefix("data: "))
        elif not line and name:
            yield name, json.loads("\n".join(data) or "{}")
            name, data = "", []
    if name:
        yield name, json.loads("\n".join(data) or "{}")


def warm(stream: Stream, cache: AnswerCache, job: Job, force: bool, transform: Transform | None = None) -> str:
    """Generate (or find) one answer and pin it; returns the status to print:
    GENERATED, CACHED or "chyba: …".

    A job with a query transform runs it first through ``transform`` and pins
    the cached transform. ``force`` regenerates the answer, not the transform:
    a new query would give the answer a new key and leave the old one pinned.
    """

    body = job.body
    if job.transform:
        if transform is None:
            return "chyba: úpravu dotazu nelze spustit"
        try:
            result = transform(job.transform)
        except Exception as exc:
            return f"chyba: úprava dotazu: {exc}"
        transformed = str(result.get("transformed_query") or "").strip()
        if not transformed:
            return "chyba: úprava dotazu vrátila prázdný výsledek"
        if result.get("cache_key"):
            cache.pin_transform(result["cache_key"])
        body = with_transformed_query(job, transformed)
    body = {**body, "bypass_cache": True} if force else body
    with closing(stream(body)) as lines:
        events = sse_events(lines)
        for name, data in events:
            if name == "error":
                # Read to the end, so the stream records its error rather than
                # a disconnect (as after "done").
                _drain(events)
                return f"chyba: {data.get('detail')}"
            if name == "sources" and data.get("cache_hit"):
                # Already cached: disconnect rather than sit through the replay.
                return CACHED if _pin(cache, data.get("cache_key")) else _not_pinned()
            if name == "done":
                _drain(events)
                if not str(data.get("answer") or "").strip():
                    return "chyba: prázdná odpověď"
                if data.get("finish_reason", "stop") != "stop":
                    reason = data.get("finish_reason")
                    return f"chyba: odpověď nebyla dokončena ({f'důvod {reason}' if reason else 'model neuvedl důvod'})"
                return GENERATED if _pin(cache, data.get("cache_key")) else _not_pinned()
    return "chyba: odpověď skončila předčasně"


def _drain(events: Iterator[Any]) -> None:
    for _ in events:
        pass


def _pin(cache: AnswerCache, key: str | None) -> bool:
    return bool(key) and cache.pin(key)


def _not_pinned() -> str:
    return "chyba: záznam v mezipaměti nenalezen (je mezipaměť zapnutá a ANSWER_CACHE_PATH stejná jako v aplikaci?)"


class WarmRun:
    """Jobs run by ``concurrency`` worker threads in queue order.

    Cancelling drops the jobs not started yet; the running ones finish.
    ``run_job`` returns a status as warm() does and must not raise. ``cached``
    counts the requests found (and pinned) before the run, which need no job.
    """

    def __init__(self, jobs: list[Job], run_job: Callable[[Job], str], concurrency: int, cached: int = 0) -> None:
        self.jobs = jobs
        self.run_job = run_job
        self.concurrency = max(1, min(concurrency, MAX_CONCURRENCY))
        self.started_at = time.time()
        self.finished_at: float | None = None
        self.cancelled = False
        self.generated = self.failed = 0
        self.cached = self._cached_up_front = cached
        self.errors: list[dict[str, str]] = []
        self._next = 0
        self._running = 0
        self._lock = threading.Lock()
        self._threads: list[threading.Thread] = []

    def start(self, wrap: Callable[[Callable[[], None]], Callable[[], None]] = lambda work: work) -> None:
        """Start the workers; ``wrap`` adapts each worker's function, e.g. to
        run it in a copy of the caller's context."""

        workers = min(self.concurrency, len(self.jobs))
        with self._lock:
            self._running = workers
            if not workers:
                self.finished_at = time.time()
        for _ in range(workers):
            thread = threading.Thread(target=wrap(self._work), name="cache-warm", daemon=True)
            self._threads.append(thread)
            thread.start()

    def _take(self) -> Job | None:
        with self._lock:
            if self.cancelled or self._next >= len(self.jobs):
                return None
            self._next += 1
            return self.jobs[self._next - 1]

    def _work(self) -> None:
        try:
            while (job := self._take()) is not None:
                try:
                    status = self.run_job(job)
                except Exception as exc:  # A worker must survive any job.
                    logger.exception("Warming %s failed", job.label())
                    status = f"chyba: {exc}"
                self._record(job, status)
        finally:
            with self._lock:
                self._running -= 1
                if not self._running:
                    self.finished_at = time.time()

    def _record(self, job: Job, status: str) -> None:
        with self._lock:
            if status == GENERATED:
                self.generated += 1
            elif status == CACHED:
                self.cached += 1
            else:
                self.failed += 1
                if len(self.errors) < MAX_RUN_ERRORS:
                    self.errors.append({"job": job.label(), "error": status.removeprefix("chyba: ")})

    def cancel(self) -> None:
        with self._lock:
            self.cancelled = True

    @property
    def finished(self) -> bool:
        return self.finished_at is not None

    def join(self, timeout: float | None = None) -> None:
        for thread in self._threads:
            thread.join(timeout)

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            done = self.generated + self.cached + self.failed
            started = self._next + self._cached_up_front
            return {
                "state": "running" if self.finished_at is None else "cancelled" if self.cancelled else "finished",
                "cancelled": self.cancelled,
                "total": len(self.jobs) + self._cached_up_front,
                "done": done,
                "running": started - done,
                "pending": 0 if self.cancelled else len(self.jobs) - self._next,
                "generated": self.generated,
                "cached": self.cached,
                "failed": self.failed,
                "errors": list(self.errors),
                "concurrency": self.concurrency,
                "started_at": self.started_at,
                "finished_at": self.finished_at,
            }
