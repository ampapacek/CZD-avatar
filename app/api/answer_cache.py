"""The admin Cache dialog: answer-cache entries and warming."""

from __future__ import annotations

import contextvars
import functools
import logging
import threading
from collections import Counter
from collections.abc import Iterator
from contextlib import closing

from fastapi import APIRouter, Header, HTTPException, Response
from fastapi.encoders import jsonable_encoder

from app.api import chat as chat_api
from app.api import deps
from app.api import query_transform as query_transform_api
from app.api.prompt_presets import get_prompt_presets
from app.api.settings import get_public_settings, list_questions
from app.chat import answer_cache, cache_warming
from app.chat.answer_cache import CACHE_VERSION as ANSWER_CACHE_VERSION
from app.chat.answer_cache import AnswerCache
from app.instance import builtin_prompt_names
from app.llm.client import llm_timeout
from app.models import (
    AnswerCacheFilter,
    AnswerCachePinRequest,
    AnswerCacheWarmRequest,
    ChatRequest,
    QueryTransformRequest,
)

logger = logging.getLogger(__name__)

router = APIRouter()


# Admin Cache dialog -----------------------------------------------------------
# Admin access as elsewhere: a logged-in admin account, or the shared admin
# password, sent in a header so it stays out of URLs and access logs.

# Rows the list returns; the rest is counted but left out.
ANSWER_CACHE_LIST_LIMIT = 500


def _admin_answer_cache(admin_password: str | None) -> AnswerCache:
    if not deps.admin_authorized(admin_password):
        raise HTTPException(status_code=403, detail="Správa cache vyžaduje admin přístup.")
    cache = deps.get_answer_cache()
    if cache is None:
        raise HTTPException(status_code=404, detail="Cache odpovědí je vypnutá (ANSWER_CACHE_ENABLED).")
    return cache


def _answer_cache_entries(cache: AnswerCache) -> list[dict[str, object]]:
    """The live entries, each marked stale when it was made for another server
    configuration or cache version: an identical request now has another key,
    so such an entry is never hit again."""

    names = {
        **builtin_prompt_names(),
        **{preset["id"]: preset.get("name") for preset in deps.shared_presets()},
    }
    entries = cache.entries()
    for entry in entries:
        # The entry's settings are those of the parts that ran for it.
        server = entry.pop("server") or {}
        retriever = entry["retriever"] if entry["collection"] != answer_cache.NO_SOURCES_COLLECTION else None
        current = answer_cache.server_settings(deps.settings, retriever, bool(server.get("reranker")))
        entry["stale"] = (
            entry.pop("cache_version") != ANSWER_CACHE_VERSION
            or current is None
            or server != current
        )
        entry["prompt_preset_name"] = names.get(entry["prompt_preset_id"])
    return entries


def _matches(entry: dict[str, object], selection: AnswerCacheFilter) -> bool:
    query = (selection.q or "").strip().casefold()
    return (
        (not selection.wp_id or entry["wp_id"] == selection.wp_id)
        and (not selection.llm_provider or entry["llm_provider"] == selection.llm_provider)
        and (not selection.model or entry["model"] == selection.model)
        and (selection.pinned is None or entry["pinned"] == selection.pinned)
        and (selection.stale is None or entry["stale"] == selection.stale)
        and (not query or query in str(entry["question"]).casefold())
        and (not selection.prompt_preset_id or entry["prompt_preset_id"] == selection.prompt_preset_id)
        and (not selection.collection or entry["collection"] == selection.collection)
    )


@router.get("/answer-cache")
def list_answer_cache(
    wp_id: str | None = None,
    llm_provider: str | None = None,
    model: str | None = None,
    pinned: bool | None = None,
    stale: bool | None = None,
    q: str | None = None,
    prompt_preset_id: str | None = None,
    collection: str | None = None,
    x_admin_password: str | None = Header(default=None),
) -> dict[str, object]:
    cache = _admin_answer_cache(x_admin_password)
    entries = _answer_cache_entries(cache)
    selection = AnswerCacheFilter(
        wp_id=wp_id, llm_provider=llm_provider, model=model, pinned=pinned, stale=stale, q=q,
        prompt_preset_id=prompt_preset_id, collection=collection,
    )
    matching = [entry for entry in entries if _matches(entry, selection)]
    # The provider, model, profile and collection filters offer what is
    # stored, whatever the filter.
    models = Counter((entry["llm_provider"], entry["model"]) for entry in entries if entry["model"])
    profiles = Counter(
        (entry["prompt_preset_id"], entry["prompt_preset_name"]) for entry in entries if entry["prompt_preset_id"]
    )
    collections = Counter(entry["collection"] for entry in entries if entry["collection"])
    return {
        "stats": {
            "entries": len(entries),
            "pinned": sum(entry["pinned"] for entry in entries),
            "stale": sum(entry["stale"] for entry in entries),
            "hits": sum(entry["hit_count"] for entry in entries),
            "size_bytes": cache.size_bytes(),
            "ttl_days": deps.settings.answer_cache_ttl_days,
            "max_entries": deps.settings.answer_cache_max_entries,
        },
        "matching": len(matching),
        "entries": matching[:ANSWER_CACHE_LIST_LIMIT],
        "models": [
            {"llm_provider": provider, "model": model, "entries": count}
            for (provider, model), count in sorted(models.items(), key=lambda item: (item[0][0] or "", item[0][1]))
        ],
        "profiles": [
            {"prompt_preset_id": preset_id, "prompt_preset_name": name, "entries": count}
            for (preset_id, name), count in sorted(profiles.items(), key=lambda item: (item[0][1] or item[0][0]).casefold())
        ],
        "collections": [{"collection": value, "entries": count} for value, count in sorted(collections.items())],
    }


# Warming runs one at a time, in worker threads of this process; a restart
# ends it. Before /answer-cache/{key}, which would match these paths too.
_warm_run: cache_warming.WarmRun | None = None
_warm_lock = threading.Lock()


def _warm_fetch(path: str, params: dict[str, str]) -> object:
    """What scripts/warm_cache.py reads over HTTP, read in-process."""

    if path == "/settings":
        return jsonable_encoder(get_public_settings(chat_api.WARM_HTTP_REQUEST))
    if path == "/prompt-presets":
        return jsonable_encoder(get_prompt_presets())
    if path == "/questions":
        return list_questions(params.get("wp_id"))
    raise ValueError(path)


def _warm_stream(body: dict[str, object]) -> Iterator[str]:
    """The lines of /chat/stream for one request, as warm() reads them."""

    with llm_timeout(deps.settings.cache_warm_llm_timeout_seconds):
        try:
            events, _ = chat_api.chat_events(ChatRequest(**body), chat_api.WARM_HTTP_REQUEST)
        except HTTPException as exc:
            yield deps.sse_event("error", {"detail": exc.detail})
            return
        with closing(events):
            for event in events:
                yield from event.split("\n")


def _warm_transform(body: dict[str, object]) -> dict[str, object]:
    """/query-transform for one request, in-process, as warm() calls it."""

    with llm_timeout(deps.settings.cache_warm_llm_timeout_seconds):
        try:
            response = query_transform_api.transform_query(QueryTransformRequest(**body), chat_api.WARM_HTTP_REQUEST)
        except HTTPException as exc:
            raise RuntimeError(exc.detail) from exc
    return response.model_dump()


def _cached_keys(job: cache_warming.Job, cache: AnswerCache) -> tuple[str | None, str | None]:
    """The answer's key and the query transform's key (None without one), as
    far as they are known without generating anything: a job whose transform
    is not cached yet (or is not an LLM transform) has no answer key yet."""

    if not job.transform:
        return chat_api.chat_cache_key(ChatRequest(**job.body)), None
    transform_key = query_transform_api.transform_cache_key(QueryTransformRequest(**job.transform))
    transformed = cache.get_transform(transform_key) if transform_key else None
    if not transformed:
        return None, transform_key
    body = cache_warming.with_transformed_query(job, transformed)
    return chat_api.chat_cache_key(ChatRequest(**body)), transform_key


def _warm_status() -> dict[str, object]:
    return _warm_run.snapshot() if _warm_run is not None else {"state": "idle"}


@router.get("/answer-cache/warm")
def get_answer_cache_warm(x_admin_password: str | None = Header(default=None)) -> dict[str, object]:
    _admin_answer_cache(x_admin_password)
    return _warm_status()


@router.post("/answer-cache/warm")
def start_answer_cache_warm(
    request: AnswerCacheWarmRequest, x_admin_password: str | None = Header(default=None)
) -> dict[str, object]:
    """Count the requests and how many are already cached (dry_run), or start
    warming. The answers are pinned."""

    global _warm_run
    cache = _admin_answer_cache(x_admin_password)
    options = request.model_dump(include={"wp", "questions", "profile", "provider", "model", "collection"})
    try:
        # The shared password unlocks the models that are not public, as for
        # the script; an admin account unlocks them by itself (the workers run
        # in its context).
        jobs = cache_warming.build_jobs(_warm_fetch, options, deps.settings.admin_password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if request.dry_run:
        keys = (_cached_keys(job, cache)[0] for job in jobs)
        return {"jobs": len(jobs), "cached": sum(1 for key in keys if key and cache.contains(key))}
    if not jobs:
        raise HTTPException(status_code=400, detail="Výběru neodpovídá žádný požadavek.")
    with _warm_lock:
        if _warm_run is not None and not _warm_run.finished:
            raise HTTPException(status_code=409, detail="Předgenerování už běží.")
        cached = 0
        if not request.force:
            # The answers already there are pinned now, so the workers only
            # wait on the ones to generate and the count is right from the start.
            to_generate = []
            for job in jobs:
                key, transform_key = _cached_keys(job, cache)
                if key and cache.contains(key) and cache.pin(key):
                    if transform_key:
                        cache.pin_transform(transform_key)
                    cached += 1
                else:
                    to_generate.append(job)
            jobs = to_generate
        run = cache_warming.WarmRun(
            jobs,
            lambda job: cache_warming.warm(_warm_stream, cache, job, request.force, _warm_transform),
            request.concurrency,
            cached,
        )
        # Each worker in its own copy of this request's context, so it runs as
        # the logged-in admin, if any.
        run.start(lambda work: functools.partial(contextvars.copy_context().run, work))
        _warm_run = run
    logger.info(
        "Answer cache warming started: %d requests, %d already cached, concurrency %d",
        len(jobs), cached, run.concurrency,
    )
    return run.snapshot()


@router.post("/answer-cache/warm/cancel")
def cancel_answer_cache_warm(x_admin_password: str | None = Header(default=None)) -> dict[str, object]:
    """Drop the requests not started yet; the running ones finish."""

    _admin_answer_cache(x_admin_password)
    if _warm_run is not None:
        _warm_run.cancel()
    return _warm_status()


@router.get("/answer-cache/{key}")
def get_answer_cache_entry(key: str, x_admin_password: str | None = Header(default=None)) -> dict[str, object]:
    stored = _admin_answer_cache(x_admin_password).peek(key)
    if stored is None:
        raise HTTPException(status_code=404, detail="Záznam v cache neexistuje.")
    key_input, payload = stored
    # Credentials never reach the key input; the prompts are long but are the
    # point of a preview.
    return {"key": key, "settings": key_input, "answer": payload.get("answer", ""), "sources": payload.get("sources", [])}


@router.put("/answer-cache/{key}/pin")
def pin_answer_cache_entry(
    key: str,
    body: AnswerCachePinRequest,
    x_admin_password: str | None = Header(default=None),
) -> dict[str, object]:
    cache = _admin_answer_cache(x_admin_password)
    if not (cache.pin(key) if body.pinned else cache.unpin(key)):
        raise HTTPException(status_code=404, detail="Záznam v cache neexistuje.")
    return {"key": key, "pinned": body.pinned}


@router.delete("/answer-cache/{key}", status_code=204)
def delete_answer_cache_entry(key: str, x_admin_password: str | None = Header(default=None)) -> Response:
    if not _admin_answer_cache(x_admin_password).delete(key):
        raise HTTPException(status_code=404, detail="Záznam v cache neexistuje.")
    return Response(status_code=204)


@router.post("/answer-cache/delete")
def delete_answer_cache_entries(
    selection: AnswerCacheFilter,
    x_admin_password: str | None = Header(default=None),
) -> dict[str, object]:
    """Delete every entry the filter matches, beyond the listed ones too."""

    cache = _admin_answer_cache(x_admin_password)
    keys = [entry["key"] for entry in _answer_cache_entries(cache) if _matches(entry, selection)]
    return {"deleted": cache.delete_many(keys)}
