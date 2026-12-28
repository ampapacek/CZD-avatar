"""`GET /admin/stats`: the numbers of the admin statistics (see docs/analytics.md)."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query

from app.accounts import quota_day
from app.api import deps
from app.api.accounts import require_admin
from app.auth import get_store
from app.chat.analytics_fields import CUSTOM_PROVIDER
from app.instance import instance_config
from app.stores.prompt_presets import load_prompt_presets
from app.usage_stats import PERIODS, RecentEvents, build_stats

router = APIRouter()

recent_events = RecentEvents()


@router.get("/admin/stats")
def admin_stats(
    days: int = 30,
    provider: Annotated[str | None, Query(max_length=200)] = None,
    source: Literal["app", "all"] = "app",
) -> dict[str, object]:
    """Usage in the last ``days`` days against the same time before them.

    ``source`` is ``app`` for requests from the page only, ``all`` to add the
    direct API ones.
    """

    require_admin()
    if days not in PERIODS:
        raise HTTPException(status_code=422, detail=f"days must be one of {', '.join(map(str, PERIODS))}.")
    today = date.fromisoformat(quota_day())
    events = recent_events.get(deps.analytics.directory, today)
    stats = build_stats(events, today=today, days=days, provider=provider or None, app_only=source == "app")
    store = get_store()
    for period in (stats["current"], stats["previous"]):
        # From the accounts database, so the same number under every filter.
        period["active_users"] = store.count_active_users(period["from"], period["to"])
    _add_names(stats)
    return {"source": source, **stats}


def _add_names(stats: dict) -> None:
    """Names for the recorded ids. What is no longer configured keeps its id."""

    instance = instance_config()
    wp_labels = {wp.id: wp.label for wp in instance.wps}
    provider_names = {CUSTOM_PROVIDER: "Vlastní poskytovatel"} | {entry.id: entry.name for entry in instance.providers}
    model_names = {
        (entry.id, model.id): model.display_name for entry in instance.providers for model in entry.models
    }
    prompts = {
        preset["id"]: (preset["name"], preset["wp_id"]) for preset in load_prompt_presets(deps.settings.prompt_presets_path)
    }
    prompts |= {prompt.id: (prompt.name, wp.id) for wp in instance.wps for prompt in wp.builtin_prompts}
    for row in stats["wps"]:
        row["label"] = wp_labels.get(row["id"], row["id"])
    for row in stats["providers"]:
        row["name"] = provider_names.get(row["id"], row["id"])
    for row in stats["models"]:
        row["provider_name"] = provider_names.get(row["provider"], row["provider"])
        # Empty unless the config sets one.
        row["display_name"] = model_names.get((row["provider"], row["model"]), "")
    for row in stats["prompts"]:
        row["name"], row["wp_id"] = prompts.get(row["id"], (row["id"], None))
    stats["used_providers"] = [{"id": key, "name": provider_names.get(key, key)} for key in stats["used_providers"]]
