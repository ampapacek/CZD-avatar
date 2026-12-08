from __future__ import annotations

import json
import re
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.chat.query_transforms import normalize_query_transform
from app.stores.files import atomic_write_text, file_lock
from app.instance import builtin_prompt_names, default_wp_id


def load_prompt_presets(path: Path) -> list[dict[str, Any]]:
    data = _load_document(path)
    presets = data.get("presets") if isinstance(data, dict) else data
    if not isinstance(presets, list):
        return []
    return [_normalize_preset(item) for item in presets if isinstance(item, dict)]


def load_builtin_prompt_overrides(path: Path) -> dict[str, dict[str, Any]]:
    data = _load_document(path)
    raw_overrides = data.get("builtin_overrides") if isinstance(data, dict) else None
    if not isinstance(raw_overrides, dict):
        return {}
    overrides: dict[str, dict[str, Any]] = {}
    for prompt_id, value in raw_overrides.items():
        if not isinstance(value, dict):
            continue
        query_transform = normalize_query_transform(value.get("query_transform"))
        if query_transform is not None:
            overrides[str(prompt_id)] = {"query_transform": query_transform}
    return overrides


def save_prompt_preset(
    path: Path,
    name: str,
    system_prompt: str,
    user_prompt_template: str,
    wp_id: str | None = None,
    note: str = "",
    placeholders: dict[str, Any] | None = None,
    query_transform: dict[str, Any] | None = None,
    preset_id: str | None = None,
    owner_id: str | None = None,
) -> dict[str, Any]:
    with file_lock(path):
        return _save_prompt_preset_locked(
            path,
            name,
            system_prompt,
            user_prompt_template,
            wp_id,
            note,
            placeholders,
            query_transform,
            preset_id,
            owner_id,
        )


def _save_prompt_preset_locked(
    path: Path,
    name: str,
    system_prompt: str,
    user_prompt_template: str,
    wp_id: str | None = None,
    note: str = "",
    placeholders: dict[str, Any] | None = None,
    query_transform: dict[str, Any] | None = None,
    preset_id: str | None = None,
    owner_id: str | None = None,
) -> dict[str, Any]:
    presets = load_prompt_presets(path)
    existing = next((preset for preset in presets if preset["id"] == preset_id), None) if preset_id else None
    resolved_id = preset_id or _slugify(name)
    # A new id also avoids the built-in prompt ids, which it would hide.
    taken = {preset["id"] for preset in presets if preset["id"] != preset_id}
    if not preset_id:
        taken |= set(builtin_prompt_names())
    if resolved_id in taken:
        suffix = 2
        while _with_suffix(resolved_id, suffix) in taken:
            suffix += 1
        resolved_id = _with_suffix(resolved_id, suffix)
    # Keep ownership stable across updates. An ownerless preset has no owner_id to
    # match, so reaching this point for one requires the admin password (see
    # _can_modify_prompt_preset); that admin-authorized edit claims it for the
    # editing browser.
    resolved_owner = (existing.get("owner_id") if existing else "") or (owner_id or "").strip()
    resolved_wp_id = _preset_wp_id(wp_id if wp_id is not None else (existing.get("wp_id") if existing else None))
    record = {
        "id": resolved_id,
        "name": name.strip(),
        "wp_id": resolved_wp_id,
        "note": note,
        "system_prompt": system_prompt,
        "user_prompt_template": user_prompt_template,
        "placeholders": _normalize_placeholders(placeholders),
        "query_transform": normalize_query_transform(query_transform),
        "owner_id": resolved_owner,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    next_presets = [record, *[preset for preset in presets if preset["id"] != resolved_id]]
    _write_presets(path, next_presets)
    return record


def delete_prompt_preset(path: Path, preset_id: str) -> bool:
    with file_lock(path):
        return _delete_prompt_preset_locked(path, preset_id)


def _delete_prompt_preset_locked(path: Path, preset_id: str) -> bool:
    presets = load_prompt_presets(path)
    next_presets = [preset for preset in presets if preset["id"] != preset_id]
    if len(next_presets) == len(presets):
        return False
    _write_presets(path, next_presets)
    return True


def save_builtin_prompt_override(
    path: Path,
    prompt_id: str,
    query_transform: dict[str, Any],
) -> dict[str, Any]:
    normalized = normalize_query_transform(query_transform)
    if normalized is None:
        raise ValueError("A query transformation is required.")
    with file_lock(path):
        overrides = load_builtin_prompt_overrides(path)
        record = {"query_transform": normalized}
        overrides[prompt_id] = record
        _write_document(path, load_prompt_presets(path), overrides)
    return record


def delete_builtin_prompt_override(path: Path, prompt_id: str) -> bool:
    with file_lock(path):
        overrides = load_builtin_prompt_overrides(path)
        if prompt_id not in overrides:
            return False
        del overrides[prompt_id]
        _write_document(path, load_prompt_presets(path), overrides)
        return True


def _write_presets(path: Path, presets: list[dict[str, Any]]) -> None:
    _write_document(path, presets, load_builtin_prompt_overrides(path))


def _write_document(
    path: Path,
    presets: list[dict[str, Any]],
    builtin_overrides: dict[str, dict[str, Any]],
) -> None:
    atomic_write_text(
        path,
        json.dumps(
            {"presets": presets, "builtin_overrides": builtin_overrides},
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
    )


def _load_document(path: Path) -> dict[str, Any] | list[Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}
    return data if isinstance(data, (dict, list)) else {}


def _normalize_preset(item: dict[str, Any]) -> dict[str, Any]:
    name = str(item.get("name") or "Prompt").strip()
    preset_id = str(item.get("id") or _slugify(name)).strip()
    return {
        "id": preset_id,
        "name": name,
        "wp_id": _preset_wp_id(item.get("wp_id")),
        "note": str(item.get("note") or ""),
        "system_prompt": str(item.get("system_prompt") or ""),
        "user_prompt_template": str(item.get("user_prompt_template") or ""),
        "placeholders": _normalize_placeholders(item.get("placeholders")),
        "query_transform": normalize_query_transform(item.get("query_transform")),
        "owner_id": str(item.get("owner_id") or ""),
        "updated_at": str(item.get("updated_at") or ""),
    }


def _preset_wp_id(value: Any) -> str:
    # A WP this server does not define is kept, not rewritten to the default:
    # the presets file can be shared by servers that offer different WPs.
    return str(value or "").strip() or default_wp_id()


PRESET_ID_MAX_LENGTH = 64


def _slugify(value: str) -> str:
    # Drop the accents first so "Rodič WS" becomes "rodic-ws", not "rodi-ws".
    # Cut to PRESET_ID_MAX_LENGTH, the longest id POST /prompt-presets accepts.
    ascii_value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_value.strip().lower()).strip("-")
    slug = slug[:PRESET_ID_MAX_LENGTH].strip("-")
    return slug or f"prompt-{int(datetime.now(timezone.utc).timestamp())}"


def _with_suffix(base_id: str, suffix: int) -> str:
    tail = f"-{suffix}"
    return f"{base_id[: PRESET_ID_MAX_LENGTH - len(tail)]}{tail}"


def _normalize_placeholders(value: Any) -> dict[str, dict[str, Any]]:
    """Normalize an inline ``name -> PlaceholderDef`` map into stored records.

    Inline defs are the highest-precedence placeholder source. Each value keeps
    the ``PlaceholderDef`` shape (``label``/``kind``/``help``/``default``/
    ``options``); unknown kinds fall back to ``text`` and options are only kept
    for ``select``.
    """

    if not isinstance(value, dict):
        return {}
    result: dict[str, dict[str, Any]] = {}
    for name, definition in value.items():
        if not isinstance(definition, dict):
            continue
        kind = str(definition.get("kind") or "text").strip()
        if kind not in {"select", "text"}:
            kind = "text"
        help_value = definition.get("help")
        result[str(name)] = {
            "label": str(definition.get("label") or name).strip(),
            "kind": kind,
            "help": (str(help_value).strip() if help_value not in (None, "") else None),
            "default": str(definition.get("default") or ""),
            "options": _normalize_inline_options(definition.get("options")) if kind == "select" else [],
        }
    return result


def _normalize_inline_options(value: Any) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    options: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        option_name = str(item.get("name") or "").strip()
        if not option_name:
            continue
        options.append(
            {
                "name": option_name,
                "label": str(item.get("label") or option_name).strip(),
                "text": str(item.get("text") or ""),
            }
        )
    return options
