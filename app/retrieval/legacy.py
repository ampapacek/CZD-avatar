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
from app.retrieval.registry import RETRIEVER_TYPES, Retrievers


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
