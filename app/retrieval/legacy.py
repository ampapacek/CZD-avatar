"""The bridge between the old request and settings shape and configured retrievers.

The browser, cache warming and the scripts still send the flat fields
``retrieval_backend`` (a retriever *type* name) and ``msearch_collection`` (a
remote collection id), and ``/settings`` still serves ``msearch_defaults``,
``retrieval_defaults`` and ``msearch_collection_id``. Everything that maps
those onto the retrievers of the instance config is here, so that step 1b-ii,
which replaces the request with a ``retrieval`` object, can delete this module.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.instance import default_collection, get_wp_config, instance_config, load_wp_configs, resolve_wp_id
from app.retrieval.base import RetrievalParams
from app.retrieval.msearch import MODES as MSEARCH_MODES
from app.retrieval.registry import RETRIEVER_TYPES, Retrievers
from app.retrieval.reranker import RerankerConfig


# The provider policy's refusal, worded as the browser has always shown it.
COLLECTION_RESTRICTED_DETAIL = "This mSearch collection is available only with the provider(s): {providers}."


class RetrievalRefused(ValueError):
    """The request names a retriever type its WP does not offer."""


@dataclass(frozen=True, slots=True)
class Resolution:
    """Which configured retriever a request goes to, and the collection id sent to it."""

    retriever: str
    # The retriever's type name, as ``retrieval_backend`` names it.
    type: str
    # The retriever's own collection id; None for a retriever that is one corpus.
    collection: str | None


def _type_label(type_name: str) -> str:
    retriever_type = RETRIEVER_TYPES.get(type_name)
    return (retriever_type.label if retriever_type else "") or type_name


def collection_type(collection: Any) -> str:
    entry = instance_config().retriever(collection.retriever)
    return entry.type if entry else ""


def default_type(wp_id: str | None) -> str:
    """The type of the WP's default collection's retriever."""

    return collection_type(default_collection(wp_id))


def resolve(
    wp_id: str | None,
    retrieval_backend: str | None,
    collection: str | None,
    retrievers: Retrievers,
) -> Resolution:
    """The retriever and collection for the old request fields.

    In this order:
    1. ``retrieval_backend`` names a type other than the WP's default one: the
       collection the request names when it is on a retriever of that type,
       otherwise the WP's first collection on one. None: RetrievalRefused.
    2. ``collection`` is the ``remote_id`` of a configured collection (this
       WP's first, then any WP's): that collection's retriever.
    3. It is a live collection of another retriever than the default one:
       the retriever that listed it.
    4. An id nobody knows: the WP default collection's retriever, with the id
       passed through.
    5. No collection: the WP's default collection.
    A ``retrieval_backend`` that is no known type is passed through as the
    retriever id, so retrieval fails with "Unknown retrieval backend".
    """

    instance = instance_config()
    resolved_wp_id = resolve_wp_id(wp_id)
    wp = get_wp_config(resolved_wp_id)
    default = default_collection(resolved_wp_id)
    default_kind = collection_type(default)
    backend = (retrieval_backend or "").strip()
    requested = (collection or "").strip()

    def of(item: Any) -> Resolution:
        return Resolution(item.retriever, collection_type(item), item.remote_id or None)

    configured = [item for item in wp.collections if item.remote_id == requested] + [
        item for other in instance.wps if other.id != wp.id for item in other.collections if item.remote_id == requested
    ] if requested else []

    if backend and backend != default_kind:
        if backend not in RETRIEVER_TYPES:
            return Resolution(backend, backend, requested or None)
        named = next((item for item in configured if collection_type(item) == backend), None)
        if named is not None:
            return of(named)
        offered = next((item for item in wp.collections if collection_type(item) == backend), None)
        if offered is None:
            raise RetrievalRefused(backend_refusal(resolved_wp_id, backend))
        return of(offered)
    if not requested:
        return of(default)
    if configured:
        return of(configured[0])
    others = [retriever_id for retriever_id in retrievers.discovering_ids() if retriever_id != default.retriever]
    if others:
        listed = next(
            (
                item["retriever"]
                for item in retrievers.list_collections()
                if item["collection_id"] == requested and item["retriever"] in others
            ),
            None,
        )
        if listed is not None:
            entry = instance.retriever(listed)
            return Resolution(listed, entry.type if entry else "", requested)
    return Resolution(default.retriever, default_kind, requested)


def retrieval_params(request: Any, retrievers: Retrievers) -> RetrievalParams:
    """The request's flat retrieval fields as one ``RetrievalParams`` for the
    retriever they resolve to; raises RetrievalRefused."""

    resolution = resolve(request.wp_id, request.retrieval_backend, request.msearch_collection, retrievers)
    return RetrievalParams(
        retriever=resolution.retriever,
        collection=resolution.collection,
        top_k=request.top_k,
        options={
            "mode": request.msearch_mode,
            "min_confidence": request.msearch_min_confidence,
            "rescore": request.msearch_rescore,
            "min_score": request.min_score,
            "min_relative_score": request.min_relative_score,
            "dense_weight": request.dense_weight,
            "bm25_weight": request.bm25_weight,
        },
        rerank_enabled=request.rerank_enabled,
        rerank_weight=request.rerank_weight,
        rerank_candidates=request.rerank_candidates,
    )


def analytics_retrieval_fields(body: Any, backend: str, use_sources: bool) -> dict[str, object]:
    """The mSearch fields of an analytics turn record; None for another type."""

    msearch = backend == "msearch"
    return {
        "msearch_collection": body.msearch_collection if msearch and use_sources else None,
        "msearch_mode": body.msearch_mode if msearch else None,
        "msearch_rescore": body.msearch_rescore if msearch else None,
        "msearch_min_confidence": body.msearch_min_confidence if msearch else None,
    }


def policy_collection(wp_id: str | None, collection: str | None) -> str:
    """The collection the provider policy checks: the requested one, else the
    WP's default."""

    return (collection or "").strip() or default_collection(wp_id).remote_id


def wp_offers_type(wp: Any, type_name: str) -> bool:
    return any(collection_type(collection) == type_name for collection in wp.collections)


def backend_refusal(wp_id: str | None, retrieval_backend: str | None) -> str | None:
    """Why the WP cannot serve ``retrieval_backend``, or None when it can.

    Only a type the WP does not default to can be refused ("Local retrieval is
    available only for ..."); an empty or default backend always passes.
    """

    backend = (retrieval_backend or "").strip()
    resolved_wp_id = resolve_wp_id(wp_id)
    default = default_type(resolved_wp_id)
    if not backend or backend == default or backend not in RETRIEVER_TYPES:
        return None
    wp = get_wp_config(resolved_wp_id)
    if wp_offers_type(wp, backend):
        return None
    offering = [item.id for item in load_wp_configs() if wp_offers_type(item, backend)]
    available = f"available only for {', '.join(offering)}" if offering else "not enabled for any WP"
    return f"{_type_label(backend)} retrieval is {available}. Use {_type_label(default)} for {resolved_wp_id}."


def wp_collections_payload(collections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A WP's configured collections as ``/settings`` serves them today: the
    ones with a remote id, under the name ``msearch_collection_id``."""

    return [
        {"id": item["id"], "label": item["label"], "msearch_collection_id": item["remote_id"]}
        for item in collections
        if item.get("remote_id")
    ]



def use_live_collections(wp: dict[str, Any], live: list[dict[str, str]]) -> None:
    """Replace a WP payload's collections with the live list (newest first).

    The default is the configured default when the live list has it (by label
    or remote id), otherwise the newest live collection.
    """

    configured_default = next(
        (collection for collection in wp["collections"] if collection["id"] == wp["default_collection_id"]),
        None,
    )
    wp["collections"] = [
        {
            "id": entry["collection_id"],
            "label": entry["collection_name"],
            "msearch_collection_id": entry["collection_id"],
        }
        for entry in live
    ]
    default_live = _configured_default_live_collection(configured_default, live)
    wp["default_collection_id"] = (default_live or live[0])["collection_id"]


def _configured_default_live_collection(
    configured: object,
    live: list[dict[str, str]],
) -> dict[str, str] | None:
    if not isinstance(configured, dict):
        return None

    configured_label = str(configured.get("label") or "").strip()
    configured_msearch_id = str(configured.get("msearch_collection_id") or "").strip()
    for entry in live:
        if configured_label and entry["collection_name"] == configured_label:
            return entry
        if configured_msearch_id and entry["collection_id"] == configured_msearch_id:
            return entry
    return None

# --- the answer-cache key ------------------------------------------------------
#
# The key holds the request fields and the server settings each part of the
# turn uses, under the names of the old ``Settings`` fields, so that a server
# whose instance config says what its .env said keeps its cached answers. The
# type parts are here; the others are in app/chat/answer_cache.py.

KEY_PARTS_BY_TYPE: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "msearch": (
        ("msearch_collection", "msearch_mode", "msearch_min_confidence", "msearch_rescore"),
        (
            "msearch_base_url",
            "msearch_collection",
            "msearch_max_results",
            "msearch_mode",
            "msearch_min_confidence",
            "msearch_rescore",
        ),
    ),
    "local": (("dense_weight", "bm25_weight"), ("qdrant_collection", "embedding_model")),
}


def resolve_for_key(
    wp_id: str | None, retrieval_backend: str | None, collection: str | None, retrievers: Retrievers
) -> Resolution:
    """``resolve``, but a request its WP refuses gets the first retriever of the
    type it names: the key is made before the policy refuses the request."""

    try:
        return resolve(wp_id, retrieval_backend, collection, retrievers)
    except RetrievalRefused:
        backend = (retrieval_backend or "").strip()
        entry = next((item for item in instance_config().retrievers if item.type == backend), None)
        return Resolution(entry.id if entry else backend, backend, (collection or "").strip() or None)


def _config_of_type(resolution: Resolution, type_name: str) -> Any:
    """The resolved retriever's config when it has the type, else the first
    configured retriever's of that type (its values are left out of the key
    unless that type ran), else None."""

    instance = instance_config()
    entry = instance.retriever(resolution.retriever)
    if entry is None or entry.type != type_name:
        entry = next((item for item in instance.retrievers if item.type == type_name), None)
    return entry.config if entry is not None else None


def server_key_values(resolution: Resolution, reranker: RerankerConfig | None) -> dict[str, object]:
    """Every retrieval and reranking setting the key can hold, by its old name."""

    instance = instance_config()
    entry = instance.retriever(resolution.retriever)
    resolved = entry.config if entry is not None else None
    msearch = _config_of_type(resolution, "msearch")
    local = _config_of_type(resolution, "local")
    top_k = instance.retrieval.top_k
    return {
        "retrieval_backend": default_type(None),
        "top_k": top_k,
        "min_score": getattr(resolved, "min_score", None),
        "min_relative_score": getattr(resolved, "min_relative_score", None),
        "msearch_base_url": getattr(msearch, "base_url", None),
        # The old global fallback collection: the default WP's default.
        "msearch_collection": default_collection(None).remote_id,
        "msearch_max_results": top_k,
        "msearch_mode": getattr(msearch, "mode", None),
        "msearch_min_confidence": getattr(msearch, "min_confidence", None),
        "msearch_rescore": getattr(msearch, "rescore", None),
        "qdrant_collection": getattr(local, "qdrant_collection", None),
        "embedding_model": getattr(local, "embedding_model", None),
        # Whether a request that leaves reranking out gets it.
        "reranker_enabled": reranker is not None and reranker.weight > 0,
        "reranker_model": getattr(reranker, "model", None),
        "reranker_weight": getattr(reranker, "weight", None),
        "reranker_candidates": getattr(reranker, "candidates", None),
        "reranker_max_length": getattr(reranker, "max_length", None),
    }


def request_key_values(request: Any, resolution: Resolution, reranker: RerankerConfig | None) -> dict[str, object]:
    """The request's retrieval fields with every omitted one resolved to its default."""

    def resolved(value: object, default: object) -> object:
        return default if value is None else value

    entry = instance_config().retriever(resolution.retriever)
    config = entry.config if entry is not None else None
    msearch = _config_of_type(resolution, "msearch")
    return {
        "top_k": resolved(request.top_k, instance_config().retrieval.top_k),
        "retrieval_backend": request.retrieval_backend or resolution.type,
        "msearch_collection": policy_collection(request.wp_id, request.msearch_collection),
        "msearch_mode": request.msearch_mode or getattr(msearch, "mode", None),
        "msearch_min_confidence": resolved(request.msearch_min_confidence, getattr(msearch, "min_confidence", None)),
        "msearch_rescore": resolved(request.msearch_rescore, getattr(msearch, "rescore", None)),
        "min_score": resolved(request.min_score, getattr(config, "min_score", None)),
        "min_relative_score": resolved(request.min_relative_score, getattr(config, "min_relative_score", None)),
        "rerank_enabled": resolved(request.rerank_enabled, reranker is not None),
        "rerank_weight": resolved(request.rerank_weight, reranker.weight if reranker is not None else 0.0),
        "rerank_candidates": resolved(request.rerank_candidates, getattr(reranker, "candidates", None)),
    }


# --- /settings -------------------------------------------------------------------


def settings_retrieval_payload(type_names: list[str], rerank_defaults: dict[str, object]) -> dict[str, object]:
    """The retrieval keys of ``/settings`` as the browser reads them today.

    The defaults are those of the default WP's default retriever, and of the
    first mSearch retriever for the mSearch ones.
    """

    instance = instance_config()
    default = default_collection(None)
    resolution = Resolution(default.retriever, collection_type(default), default.remote_id or None)
    values = server_key_values(resolution, None)
    return {
        "top_k": instance.retrieval.top_k,
        "retrieval_backend": values["retrieval_backend"],
        "retrieval_backends": type_names,
        "retrieval_defaults": {
            "dense_weight": 0.7,
            "bm25_weight": 0.3,
            "min_score": values["min_score"],
            "min_relative_score": values["min_relative_score"],
            "msearch_min_confidence": values["msearch_min_confidence"],
            "top_k_min": 0,
            "top_k_max": 50,
            **rerank_defaults,
            # Server-side mSearch cross-encoder rescoring is always available (no
            # local model needed); only meaningful for mSearch.
            "msearch_rescore": bool(values["msearch_rescore"]),
        },
        "msearch_defaults": {
            "collection": values["msearch_collection"],
            "mode": values["msearch_mode"],
            "modes": list(MSEARCH_MODES),
            "max_results": values["msearch_max_results"],
            "min_confidence": values["msearch_min_confidence"],
        },
    }
