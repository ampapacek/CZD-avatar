"""`/settings`, the provider refresh and the WP questions."""

from __future__ import annotations

import logging
import random
import threading
import time

from fastapi import APIRouter, Request

from app.analytics import request_context
from app.api import deps
from app.auth import account_payload, current_user, requester_owner_ids
from app.chat.prompts import default_system_prompt_template, default_user_prompt_template
from app.instance import default_wp_id, get_wp_config, instance_config, shared_presets_enabled, wp_public_payload
from app.stores.placeholders import effective_global_placeholders
from app.stores.prompt_presets import load_builtin_prompt_overrides
from app.retrieval.reranker import RerankerConfig, reranker_model_available
from app.retrieval.resolve import retrievers_payload, use_live_collections, wp_collections_payload

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/settings")
def get_public_settings(request: Request, owner_id: deps.OwnerIdQuery = None) -> dict[str, object]:
    if request.headers.get("x-app-open") == "1":
        deps.analytics.event(
            "app_open",
            request_context(request, deps.settings.analytics_instance_id),
            status="ok",
            duration_ms=None,
        )
    deps.refresh_provider_state()
    owners = requester_owner_ids(owner_id)
    return {
        "placeholders": [
            deps.for_requester(record, owners)
            for record in effective_global_placeholders(deps.settings.placeholders_path)
        ],
        **deps.llm_settings_payload(),
        "retrieval": {
            "top_k": instance_config().retrieval.top_k,
            "top_k_max": 50,
            "retrievers": retrievers_payload(),
            "reranker": _reranker_payload(),
        },
        "token_budget_defaults": {
            "context_window_tokens": deps.settings.context_window_tokens,
            "output_token_budget_short": deps.settings.output_token_budget_short,
            "output_token_budget_medium": deps.settings.output_token_budget_medium,
            "output_token_budget_long": deps.settings.output_token_budget_long,
            "min_prompt_chunks": deps.settings.min_prompt_chunks,
            "token_budget_safety_margin": deps.settings.token_budget_safety_margin,
            "conversation_summary_trigger_tokens": deps.settings.conversation_summary_trigger_tokens,
            "conversation_summary_trigger_messages": deps.settings.conversation_summary_trigger_messages,
            "conversation_recent_messages": deps.settings.conversation_recent_messages,
        },
        "prompt_defaults": {
            "system_prompt": default_system_prompt_template(),
            "user_prompt_template": default_user_prompt_template(),
        },
        "wps": _wps_payload_with_live_collections(),
        "default_wp": default_wp_id(),
        "shared_presets": shared_presets_enabled(),
        "account": account_payload(current_user.get()),
        "answer_cache_enabled": deps.settings.answer_cache_enabled,
    }


def _reranker_payload() -> dict[str, object]:
    """The reranker's defaults; without a [reranker] it is not available.

    ``enabled`` says whether a request that leaves reranking out gets it: with
    a reranker whose weight is above 0.
    """

    config = deps.pipeline.reranker_config
    shown = config or RerankerConfig(model="")
    return {
        "available": config is not None and reranker_model_available(config.model),
        "enabled": config is not None and config.weight > 0,
        "model": shown.model,
        "weight": shown.weight,
        "candidates": shown.candidates,
    }


def _wps_payload_with_live_collections(force_refresh: bool = False) -> list[dict[str, object]]:
    """WP payload with each WP's collections replaced by the live mSearch list.

    The live list (cached 1h) holds every collection version for the WP, newest
    first. When it is unavailable the static WP config collections are kept as the
    offline fallback.
    """

    grouped = deps.live_collections_by_prefix(force_refresh)
    payload = wp_public_payload()
    builtin_overrides = load_builtin_prompt_overrides(deps.settings.prompt_presets_path)
    for wp in payload:
        wp["collections"] = wp_collections_payload(get_wp_config(wp["id"]))
        for prompt in wp["builtin_prompts"]:
            override = builtin_overrides.get(prompt["id"])
            if override is not None:
                prompt["query_transform"] = override["query_transform"]
        live = grouped.get(wp["collection_prefix"], []) if wp["collection_prefix"] else []
        if live:
            use_live_collections(wp, live)
    return payload


# Anyone can press the refresh button, so a forced refresh of the provider model
# lists and live collections runs at most this often for the whole server.
PROVIDER_REFRESH_COOLDOWN_SECONDS = 60.0
_provider_refresh_lock = threading.Lock()
_last_forced_provider_refresh = float("-inf")


def _claim_forced_provider_refresh() -> bool:
    global _last_forced_provider_refresh
    now = time.monotonic()
    with _provider_refresh_lock:
        if now - _last_forced_provider_refresh < PROVIDER_REFRESH_COOLDOWN_SECONDS:
            return False
        _last_forced_provider_refresh = now
        return True


@router.post("/llm-providers/refresh")
def refresh_llm_providers() -> dict[str, object]:
    forced = _claim_forced_provider_refresh()
    # Within the cooldown: answer with the lists fetched moments ago.
    deps.refresh_provider_state(force_model_refresh=forced)
    # A forced refresh re-fetches the live collection list too, so the refresh
    # button updates the per-WP collection options (not just on next load).
    return {**deps.llm_settings_payload(), "wps": _wps_payload_with_live_collections(force_refresh=forced)}


@router.get("/questions/random")
def random_question(wp_id: str | None = None) -> dict[str, str]:
    resolved_wp_id, questions = deps.load_questions_for_wp(wp_id)
    return {"question": random.choice(questions), "wp_id": resolved_wp_id}


@router.get("/questions")
def list_questions(wp_id: str | None = None) -> dict[str, object]:
    resolved_wp_id, questions = deps.load_questions_for_wp(wp_id)
    return {"questions": questions, "wp_id": resolved_wp_id}
