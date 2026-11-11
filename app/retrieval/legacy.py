"""The bridge between the old request and settings shape and configured retrievers.

The browser, cache warming and the scripts still send the flat fields
``retrieval_backend`` (a retriever *type* name) and ``msearch_collection`` (a
remote collection id), and ``/settings`` still serves ``msearch_defaults``,
``retrieval_defaults`` and ``msearch_collection_id``. Everything that maps
those onto the retrievers of the instance config is here, so that step 1b-ii,
which replaces the request with a ``retrieval`` object, can delete this module.
"""

from __future__ import annotations

from typing import Any

from app.instance import get_wp_config, instance_config, load_wp_configs, resolve_wp_id
from app.retrieval.registry import RETRIEVER_TYPES


def _type_label(type_name: str) -> str:
    retriever_type = RETRIEVER_TYPES.get(type_name)
    return (retriever_type.label if retriever_type else "") or type_name


def collection_type(collection: Any) -> str:
    entry = instance_config().retriever(collection.retriever)
    return entry.type if entry else ""


def default_type(wp_id: str | None) -> str:
    """The type of the WP's default collection's retriever."""

    wp = get_wp_config(resolve_wp_id(wp_id))
    default = next((item for item in wp.collections if item.id == wp.default_collection_id), wp.collections[0])
    return collection_type(default)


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
