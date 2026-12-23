"""From a request's ``retrieval`` object to what the pipeline runs.

The request names a configured retriever and that retriever's own collection;
what it leaves out comes from its WP and the instance config. Options are
checked against the retriever type's descriptors and every one the request
leaves out gets the retriever's configured default, so the pipeline, the
answer-cache key and analytics all see the same, complete values.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.instance import (
    WPConfig,
    default_collection,
    get_wp_config,
    group_collections_by_prefix,
    instance_config,
    load_wp_configs,
    resolve_wp_id,
    wp_collection_prefixes,
)
from app.retrieval.base import OptionError, RetrievalParams
from app.retrieval.registry import RETRIEVER_TYPES, RetrieverEntry, RetrieverType
from app.retrieval.reranker import RerankChoice, RerankerConfig, rerank_choice

# Lists the live collections of every retriever that can (``Retrievers.list_collections``).
LiveCollections = Callable[[], list[dict[str, str]]]


class RetrievalRefused(ValueError):
    """The request names a retriever that does not exist or its WP does not
    offer, or a collection that no WP of this server offers."""


@dataclass(frozen=True, slots=True)
class ResolvedRetrieval:
    """A request's retrieval with every default filled in."""

    retriever: str
    # The retriever's type name.
    type: str
    # The retriever's own collection id; None for a retriever that is one corpus.
    collection: str | None
    top_k: int
    options: Mapping[str, Any] = field(default_factory=dict)
    rerank: RerankChoice = RerankChoice(False, False, 0.0, 0)
    # What the request itself asked of the reranker (None: the server default).
    rerank_enabled: bool | None = None
    rerank_weight: float | None = None
    rerank_candidates: int | None = None

    def params(self) -> RetrievalParams:
        return RetrievalParams(
            retriever=self.retriever,
            collection=self.collection,
            top_k=self.top_k,
            options=dict(self.options),
            rerank_enabled=self.rerank_enabled,
            rerank_weight=self.rerank_weight,
            rerank_candidates=self.rerank_candidates,
        )


def retriever_type(entry: RetrieverEntry) -> RetrieverType:
    return RETRIEVER_TYPES[entry.type]


def type_label(type_name: str) -> str:
    known = RETRIEVER_TYPES.get(type_name)
    return (known.label if known else "") or type_name


def wp_retriever_ids(wp: WPConfig) -> list[str]:
    """The retrievers a WP may search: those of its configured collections and,
    for a WP with a ``collection_prefix``, every retriever that lists its live
    collections."""

    ids = [collection.retriever for collection in wp.collections]
    if wp.collection_prefix:
        ids += [entry.id for entry in instance_config().retrievers if retriever_type(entry).discovers_collections]
    return list(dict.fromkeys(ids))


def refusal(wp_id: str | None, retriever_id: str) -> str:
    """Why the WP cannot search ``retriever_id``, worded for the browser."""

    resolved_wp_id = resolve_wp_id(wp_id)
    instance = instance_config()
    entry = instance.retriever(retriever_id)
    if entry is None:
        return f"Unknown retriever '{retriever_id}'."
    offering = [wp.id for wp in load_wp_configs() if retriever_id in wp_retriever_ids(wp)]
    available = f"available only for {', '.join(offering)}" if offering else "not enabled for any WP"
    default_entry = instance.retriever(default_collection(resolved_wp_id).retriever)
    default_label = type_label(default_entry.type) if default_entry else ""
    return f"{type_label(entry.type)} retrieval is {available}. Use {default_label} for {resolved_wp_id}."


def resolve_options(entry: RetrieverEntry, requested: Mapping[str, Any]) -> dict[str, Any]:
    """Every option of the retriever's type: the requested value, checked, or
    the retriever's configured default. Raise OptionError."""

    kind = retriever_type(entry)
    unknown = sorted(set(requested) - {spec.name for spec in kind.options})
    if unknown:
        raise OptionError(f"Unknown option(s) {', '.join(unknown)} for retriever '{entry.id}'.")
    return {
        spec.name: spec.check(requested[spec.name]) if spec.name in requested else getattr(entry.config, spec.name, None)
        for spec in kind.options
    }


def _is_offered(entry: RetrieverEntry, collection: str, live_collections: LiveCollections) -> bool:
    """Whether some WP offers the retriever's collection: a configured one, or a
    live one under a WP's ``collection_prefix``. The retriever's account may
    reach more collections than the server offers."""

    if any(
        item.retriever == entry.id and item.remote_id == collection for wp in load_wp_configs() for item in wp.collections
    ):
        return True
    offered = group_collections_by_prefix(live_collections(), wp_collection_prefixes())
    return any(
        item["retriever"] == entry.id and item["collection_id"] == collection for items in offered.values() for item in items
    )


def _collection_for(
    wp: WPConfig, entry: RetrieverEntry, requested: str | None, live_collections: LiveCollections
) -> str | None:
    if not retriever_type(entry).needs_remote_id:
        return None
    if requested:
        if not _is_offered(entry, requested, live_collections):
            raise RetrievalRefused(f"Unknown collection '{requested}'.")
        return requested
    default = default_collection(wp.id)
    candidates = [default] + [item for item in wp.collections if item is not default]
    return next((item.remote_id for item in candidates if item.retriever == entry.id and item.remote_id), None)


def resolve(
    wp_id: str | None, retrieval: Any, reranker: RerankerConfig | None, live_collections: LiveCollections
) -> ResolvedRetrieval:
    """``retrieval`` (a ``RetrievalRequest``) with every default filled in.

    No retriever: the WP's default collection's. No collection: the WP's
    first collection on that retriever (its default one first).
    ``live_collections`` is asked only about a collection that is not
    configured. Raise RetrievalRefused or OptionError.
    """

    resolved_wp_id = resolve_wp_id(wp_id)
    wp = get_wp_config(resolved_wp_id)
    instance = instance_config()
    retriever_id = (retrieval.retriever or "").strip() or default_collection(resolved_wp_id).retriever
    entry = instance.retriever(retriever_id)
    if entry is None or retriever_id not in wp_retriever_ids(wp):
        raise RetrievalRefused(refusal(resolved_wp_id, retriever_id))
    rerank = retrieval.rerank
    return ResolvedRetrieval(
        retriever=entry.id,
        type=entry.type,
        collection=_collection_for(wp, entry, (retrieval.collection or "").strip() or None, live_collections),
        top_k=instance.retrieval.top_k if retrieval.top_k is None else retrieval.top_k,
        options=resolve_options(entry, retrieval.options),
        rerank=rerank_choice(reranker, rerank.enabled, rerank.weight, rerank.candidates),
        rerank_enabled=rerank.enabled,
        rerank_weight=rerank.weight,
        rerank_candidates=rerank.candidates,
    )


def retrievers_payload() -> list[dict[str, Any]]:
    """The configured retrievers as ``/settings`` serves them: what the browser
    needs to draw each one's options, with this server's defaults."""

    return [
        {
            "id": entry.id,
            "type": entry.type,
            "label": type_label(entry.type),
            "discovers_collections": retriever_type(entry).discovers_collections,
            "options": [spec.payload(getattr(entry.config, spec.name, None)) for spec in retriever_type(entry).options],
        }
        for entry in instance_config().retrievers
    ]


def wp_collections_payload(wp: WPConfig) -> list[dict[str, Any]]:
    """A WP's configured collections as ``/settings`` serves them."""

    return [
        {"id": item.id, "label": item.label, "retriever": item.retriever, "collection": item.remote_id or None}
        for item in wp.collections
    ]


def use_live_collections(wp_payload: dict[str, Any], live: list[dict[str, str]]) -> None:
    """Replace a WP payload's collections on the retrievers that listed ``live``
    (newest first) with that list; collections on other retrievers stay.

    The default is the configured default when the live list has it (by label
    or remote id), otherwise the newest live collection, unless the configured
    default is on a retriever that did not list anything.
    """

    listing = {entry["retriever"] for entry in live}
    configured = wp_payload["collections"]
    configured_default = next((item for item in configured if item["id"] == wp_payload["default_collection_id"]), None)
    live_payload = [
        {
            "id": entry["collection_id"],
            "label": entry["collection_name"],
            "retriever": entry["retriever"],
            "collection": entry["collection_id"],
        }
        for entry in live
    ]
    wp_payload["collections"] = live_payload + [item for item in configured if item["retriever"] not in listing]
    if configured_default is not None and configured_default["retriever"] not in listing:
        return
    default_live = _configured_default_live_collection(configured_default, live)
    wp_payload["default_collection_id"] = (default_live or live[0])["collection_id"]


def _configured_default_live_collection(
    configured: dict[str, Any] | None,
    live: list[dict[str, str]],
) -> dict[str, str] | None:
    if configured is None:
        return None
    label = str(configured.get("label") or "").strip()
    remote_id = str(configured.get("collection") or "").strip()
    for entry in live:
        if label and entry["collection_name"] == label:
            return entry
        if remote_id and entry["collection_id"] == remote_id:
            return entry
    return None
