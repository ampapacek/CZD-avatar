"""Shared history items."""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Response

from app.api import deps
from app.auth import new_owner_id, requester_owner_ids
from app.models import SharedHistoryItem, SharedHistorySaveRequest, SharedHistoryUpdateRequest
from app.stores.shared_history import new_item as new_shared_item

logger = logging.getLogger(__name__)

router = APIRouter()


# What anyone can store through the shared lists. Each save rewrites the whole
# JSON file, so the file is capped as well as each item. A per-browser count
# would not help: the browser makes up its own id, so a script just uses new ones.
SHARED_HISTORY_LIMITS = {"max_item_bytes": 1_000_000, "max_file_bytes": 50_000_000}

SHARED_HISTORY_FORBIDDEN_DETAIL = (
    "Tento sdílený záznam patří jinému prohlížeči. Odemkni ho sdíleným heslem, abys ho mohl smazat."
)


def _can_modify_shared_history_item(
    item: dict[str, object], owner_id: str | None, password: str | None
) -> bool:
    return deps.owned_by(item, requester_owner_ids(owner_id)) or deps.admin_authorized(password)


@router.get("/shared-history", response_model=list[SharedHistoryItem])
def get_shared_history(owner_id: deps.OwnerIdQuery = None) -> list[SharedHistoryItem]:
    # Link-only items stay out of the list, except for the browser that owns them.
    owners = requester_owner_ids(owner_id)
    return [
        SharedHistoryItem(**deps.for_requester(item, owners))
        for item in deps.shared_history_store.list()
        if item["visibility"] == "listed" or deps.owned_by(item, owners)
    ]


@router.get("/shared-history/{item_id}", response_model=SharedHistoryItem)
def get_shared_history_item(item_id: str, owner_id: deps.OwnerIdQuery = None) -> SharedHistoryItem:
    item = deps.shared_history_store.get(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    return SharedHistoryItem(**deps.for_requester(item, requester_owner_ids(owner_id)))


@router.patch("/shared-history/{item_id}", response_model=SharedHistoryItem)
def patch_shared_history_item(item_id: str, request: SharedHistoryUpdateRequest) -> SharedHistoryItem:
    existing = deps.shared_history_store.get(item_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    if not _can_modify_shared_history_item(existing, request.owner_id, request.admin_password):
        raise HTTPException(
            status_code=403,
            detail="Tento sdílený záznam patří jinému prohlížeči. Odemkni ho sdíleným heslem, abys ho mohl změnit.",
        )
    # The item as it will be stored: an edited note joins the existing answer.
    merged = {**existing, "note": existing.get("note", "") if request.note is None else request.note}
    deps.check_saved_item(deps.shared_history_store.size_bytes(), merged, **SHARED_HISTORY_LIMITS)
    updated = deps.shared_history_store.update(
        item_id,
        visibility=request.visibility,
        note=request.note,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    return SharedHistoryItem(**deps.for_requester(updated, requester_owner_ids(request.owner_id)))


@router.post("/shared-history", response_model=SharedHistoryItem)
def post_shared_history(request: SharedHistorySaveRequest) -> SharedHistoryItem:
    deps.check_saved_item(deps.shared_history_store.size_bytes(), deps.stored_fields(request), **SHARED_HISTORY_LIMITS)
    item = new_shared_item(
        owner_id=new_owner_id(request.owner_id),
        author_name=request.author_name,
        note=request.note,
        question=request.question,
        answer=request.answer,
        reasoning=request.reasoning,
        mode=request.mode,
        settings=request.settings,
        sources=request.sources,
        retrieved_chunks=request.retrieved_chunks,
        source_count=request.source_count,
        created_at=request.created_at,
        model_used=request.model_used,
        upstream_model=request.upstream_model,
        response_time_seconds=request.response_time_seconds,
        token_budget=request.token_budget,
        visibility=request.visibility,
    )
    deps.shared_history_store.add(item)
    return SharedHistoryItem(**deps.for_requester(item, requester_owner_ids(request.owner_id)))


@router.delete("/shared-history/{item_id}", status_code=204)
def remove_shared_history_item(
    item_id: str,
    owner_id: deps.OwnerIdQuery = None,
    admin_password: deps.AdminPasswordHeader = None,
) -> Response:
    existing = deps.shared_history_store.get(item_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    if not _can_modify_shared_history_item(existing, owner_id, admin_password):
        raise HTTPException(status_code=403, detail=SHARED_HISTORY_FORBIDDEN_DETAIL)
    deps.shared_history_store.delete(item_id)
    return Response(status_code=204)
