"""Shared placeholders."""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Response

from app.api import deps
from app.auth import new_owner_id, requester_owner_ids
from app.models import Placeholder, PlaceholderSaveRequest
from app.stores.placeholders import (
    DEFAULT_PLACEHOLDERS,
    delete_placeholder,
    load_placeholders,
    placeholder_name,
    save_placeholder,
)

logger = logging.getLogger(__name__)

router = APIRouter()


PLACEHOLDER_LIMITS = {"max_item_bytes": 50_000, "max_file_bytes": 5_000_000}

PLACEHOLDER_FORBIDDEN_DETAIL = (
    "Tato sdílená proměnná patří jinému prohlížeči. Odemkni ji sdíleným heslem, abys ji mohl změnit."
)
BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL = (
    "Vestavěnou sdílenou proměnnou může na serveru změnit jen uživatel se sdíleným heslem."
)


def _find_placeholder(name: str) -> dict[str, object] | None:
    return next(
        (item for item in load_placeholders(deps.settings.placeholders_path) if item["name"] == name),
        None,
    )


def _can_modify_placeholder(placeholder: dict[str, object], owner_id: str | None, password: str | None) -> bool:
    if str(placeholder.get("name") or "") in DEFAULT_PLACEHOLDERS:
        return deps.admin_authorized(password)
    return deps.owned_by(placeholder, requester_owner_ids(owner_id)) or deps.admin_authorized(password)


@router.get("/placeholders", response_model=list[Placeholder])
def get_placeholders(owner_id: deps.OwnerIdQuery = None) -> list[Placeholder]:
    owners = requester_owner_ids(owner_id)
    return [
        Placeholder(**deps.for_requester(item, owners))
        for item in load_placeholders(deps.settings.placeholders_path)
    ]


@router.post("/placeholders", response_model=Placeholder)
def post_placeholder(request: PlaceholderSaveRequest) -> Placeholder:
    # Checked under the name it will be stored as, so "LENGTH " cannot slip past
    # the checks for "length".
    name = placeholder_name(request.name)
    if not name:
        raise HTTPException(status_code=400, detail="Placeholder name is required.")
    existing = _find_placeholder(name)
    if existing is None and name in DEFAULT_PLACEHOLDERS and not deps.admin_authorized(request.admin_password):
        raise HTTPException(status_code=403, detail=BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL)
    if existing is not None and not _can_modify_placeholder(existing, request.owner_id, request.admin_password):
        if name in DEFAULT_PLACEHOLDERS:
            raise HTTPException(status_code=403, detail=BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL)
        raise HTTPException(status_code=403, detail=PLACEHOLDER_FORBIDDEN_DETAIL)
    deps.check_saved_item(deps.file_size(deps.settings.placeholders_path), deps.stored_fields(request), **PLACEHOLDER_LIMITS)
    record = save_placeholder(
        deps.settings.placeholders_path,
        name=name,
        label=request.label,
        kind=request.kind,
        help=request.help,
        default=request.default,
        options=[option.model_dump() for option in request.options],
        owner_id=new_owner_id(request.owner_id),
    )
    return Placeholder(**deps.for_requester(record, requester_owner_ids(request.owner_id)))


@router.delete("/placeholders/{name}", status_code=204)
def remove_placeholder(
    name: str,
    owner_id: deps.OwnerIdQuery = None,
    admin_password: deps.AdminPasswordHeader = None,
) -> Response:
    existing = _find_placeholder(name)
    if existing is None:
        raise HTTPException(status_code=404, detail="Placeholder not found.")
    if not _can_modify_placeholder(existing, owner_id, admin_password):
        if name in DEFAULT_PLACEHOLDERS:
            raise HTTPException(status_code=403, detail=BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL)
        raise HTTPException(status_code=403, detail=PLACEHOLDER_FORBIDDEN_DETAIL)
    delete_placeholder(deps.settings.placeholders_path, name)
    return Response(status_code=204)
