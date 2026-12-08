"""Shared prompt presets, built-in prompt overrides and `/unlock`."""

from __future__ import annotations

import logging
import re

from fastapi import APIRouter, HTTPException, Response

from app.api import deps
from app.auth import new_owner_id, requester_owner_ids
from app.chat.policy import require_known_wp
from app.instance import builtin_prompt_names, shared_presets_enabled
from app.models import (
    BuiltinPromptOverride,
    BuiltinPromptOverrideSaveRequest,
    PromptPreset,
    PromptPresetSaveRequest,
    UnlockRequest,
    UnlockResponse,
)
from app.stores.prompt_presets import (
    PRESET_ID_MAX_LENGTH,
    delete_builtin_prompt_override,
    delete_prompt_preset,
    save_builtin_prompt_override,
    save_prompt_preset,
)

logger = logging.getLogger(__name__)

router = APIRouter()


PROMPT_PRESET_FORBIDDEN_DETAIL = (
    "Tento sdílený prompt patří jinému prohlížeči. Odemkni ho sdíleným heslem, abys ho mohl změnit."
)


SHARED_PRESETS_DISABLED_DETAIL = "Sdílené profily jsou na tomto serveru vypnuté."


BUILTIN_PRESET_ID_DETAIL = (
    "Pod názvem vestavěného profilu může sdílený profil uložit jen správce. Ulož si ho jako kopii."
)


PROMPT_PRESET_ID_PATTERN = re.compile(rf"[a-z0-9-]{{1,{PRESET_ID_MAX_LENGTH}}}")


PROMPT_PRESET_LIMITS = {"max_item_bytes": 200_000, "max_file_bytes": 10_000_000}


def _require_shared_presets() -> None:
    if not shared_presets_enabled():
        raise HTTPException(status_code=403, detail=SHARED_PRESETS_DISABLED_DETAIL)


def _can_modify_prompt_preset(
    preset: dict[str, object],
    owner_id: str | None,
    password: str | None,
) -> bool:
    return deps.owned_by(preset, requester_owner_ids(owner_id)) or deps.admin_authorized(password)


def _require_admin_password(password: str | None) -> None:
    if not deps.admin_authorized(password):
        raise HTTPException(
            status_code=403,
            detail="Úpravy vestavěných profilů vyžadují admin přístup.",
        )


def _builtin_prompt_exists(prompt_id: str) -> bool:
    return prompt_id in builtin_prompt_names()


@router.get("/prompt-presets", response_model=list[PromptPreset])
def get_prompt_presets(owner_id: deps.OwnerIdQuery = None) -> list[PromptPreset]:
    owners = requester_owner_ids(owner_id)
    return [
        PromptPreset(**deps.for_requester(preset, owners))
        for preset in deps.shared_presets()
    ]


@router.post("/unlock", response_model=UnlockResponse)
def unlock_models(request: UnlockRequest) -> UnlockResponse:
    return UnlockResponse(unlocked=deps.shared_password_ok(request.password))


@router.post("/prompt-presets", response_model=PromptPreset)
def post_prompt_preset(request: PromptPresetSaveRequest) -> PromptPreset:
    _require_shared_presets()
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Prompt preset name is required.")
    require_known_wp(request.wp_id)
    if request.id is not None and not PROMPT_PRESET_ID_PATTERN.fullmatch(request.id):
        raise HTTPException(status_code=400, detail="Neplatný identifikátor profilu.")
    existing = deps.find_prompt_preset(request.id) if request.id else None
    # A preset under a built-in id replaces that built-in for everybody, so only
    # an admin may save one, whoever owns an existing copy.
    if request.id and _builtin_prompt_exists(request.id):
        if not deps.admin_authorized(request.admin_password):
            raise HTTPException(status_code=400, detail=BUILTIN_PRESET_ID_DETAIL)
    elif existing is not None and not _can_modify_prompt_preset(existing, request.owner_id, request.admin_password):
        raise HTTPException(status_code=403, detail=PROMPT_PRESET_FORBIDDEN_DETAIL)
    deps.check_saved_item(deps.file_size(deps.settings.prompt_presets_path), deps.stored_fields(request), **PROMPT_PRESET_LIMITS)
    try:
        preset = save_prompt_preset(
            deps.settings.prompt_presets_path,
            name=name,
            system_prompt=request.system_prompt,
            user_prompt_template=request.user_prompt_template,
            wp_id=request.wp_id,
            note=request.note,
            placeholders={
                name: definition.model_dump() for name, definition in request.placeholders.items()
            },
            query_transform=(
                request.query_transform.model_dump()
                if request.query_transform is not None
                else None
            ),
            preset_id=request.id,
            owner_id=new_owner_id(request.owner_id),
        )
    except OSError as exc:
        logger.exception("Could not save prompt preset to %s", deps.settings.prompt_presets_path)
        raise HTTPException(
            status_code=500,
            detail="Sdílený prompt se nepodařilo uložit na server.",
        ) from exc
    return PromptPreset(**deps.for_requester(preset, requester_owner_ids(request.owner_id)))


@router.put(
    "/prompt-presets/builtin-overrides/{prompt_id}",
    response_model=BuiltinPromptOverride,
)
def put_builtin_prompt_override(
    prompt_id: str,
    request: BuiltinPromptOverrideSaveRequest,
) -> BuiltinPromptOverride:
    _require_admin_password(request.admin_password)
    if not _builtin_prompt_exists(prompt_id):
        raise HTTPException(status_code=404, detail="Vestavěný prompt nebyl nalezen.")
    try:
        override = save_builtin_prompt_override(
            deps.settings.prompt_presets_path,
            prompt_id,
            request.query_transform.model_dump(),
        )
    except OSError as exc:
        logger.exception(
            "Could not save built-in prompt override to %s",
            deps.settings.prompt_presets_path,
        )
        raise HTTPException(
            status_code=500,
            detail="Transformaci vestavěného promptu se nepodařilo uložit.",
        ) from exc
    return BuiltinPromptOverride(prompt_id=prompt_id, **override)


@router.delete(
    "/prompt-presets/builtin-overrides/{prompt_id}",
    status_code=204,
)
def remove_builtin_prompt_override(
    prompt_id: str,
    admin_password: deps.AdminPasswordHeader = None,
) -> Response:
    _require_admin_password(admin_password)
    if not _builtin_prompt_exists(prompt_id):
        raise HTTPException(status_code=404, detail="Vestavěný prompt nebyl nalezen.")
    try:
        delete_builtin_prompt_override(deps.settings.prompt_presets_path, prompt_id)
    except OSError as exc:
        logger.exception(
            "Could not delete built-in prompt override from %s",
            deps.settings.prompt_presets_path,
        )
        raise HTTPException(
            status_code=500,
            detail="Výchozí nastavení transformace se nepodařilo obnovit.",
        ) from exc
    return Response(status_code=204)


@router.delete("/prompt-presets/{preset_id}", status_code=204)
def remove_prompt_preset(
    preset_id: str,
    owner_id: deps.OwnerIdQuery = None,
    admin_password: deps.AdminPasswordHeader = None,
) -> Response:
    _require_shared_presets()
    existing = deps.find_prompt_preset(preset_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Prompt preset not found.")
    if not _can_modify_prompt_preset(existing, owner_id, admin_password):
        raise HTTPException(status_code=403, detail=PROMPT_PRESET_FORBIDDEN_DETAIL)
    delete_prompt_preset(deps.settings.prompt_presets_path, preset_id)
    return Response(status_code=204)
