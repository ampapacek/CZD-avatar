"""Reading a retriever's (or the reranker's) own table of the instance config.

Each retriever type describes its settings as a frozen dataclass. A field
without a default is required; the others take their default when the key is
missing. Unknown keys are refused, so a typo does not pass silently.
"""

from __future__ import annotations

import dataclasses
import os
import types
import typing
from collections.abc import Mapping
from pathlib import Path
from typing import Any, TypeVar

import app.config

T = TypeVar("T")


class RetrieverConfigError(ValueError):
    """A retriever's or the reranker's settings are invalid."""


def read_config(cls: type[T], raw: Mapping[str, Any]) -> T:
    """``cls`` filled from ``raw``; raise RetrieverConfigError."""

    if not isinstance(raw, Mapping):
        raise RetrieverConfigError("must be a table.")
    fields = {field.name: field for field in dataclasses.fields(cls) if field.init}
    unknown = sorted(set(raw) - set(fields))
    if unknown:
        raise RetrieverConfigError(f"unknown key(s) {', '.join(unknown)}.")
    hints = typing.get_type_hints(cls)
    values: dict[str, Any] = {}
    for name, field in fields.items():
        if name not in raw:
            if field.default is dataclasses.MISSING and field.default_factory is dataclasses.MISSING:
                raise RetrieverConfigError(f"needs '{name}'.")
            continue
        values[name] = _convert(name, raw[name], hints[name])
    return cls(**values)


def _convert(name: str, value: Any, hint: Any) -> Any:
    allowed = [arg for arg in typing.get_args(hint)] if _is_union(hint) else [hint]
    if value is None and type(None) in allowed:
        return None
    for kind in allowed:
        if kind is bool and isinstance(value, bool):
            return value
        if kind is int and isinstance(value, int) and not isinstance(value, bool):
            return value
        if kind is float and isinstance(value, (int, float)) and not isinstance(value, bool):
            return float(value)
        if kind is str and isinstance(value, str):
            return value.strip()
        if kind is Path and isinstance(value, str) and value.strip():
            return Path(value.strip())
    names = " or ".join("path" if kind is Path else getattr(kind, "__name__", str(kind)) for kind in allowed)
    raise RetrieverConfigError(f"'{name}' must be a {names}.")


def _is_union(hint: Any) -> bool:
    return typing.get_origin(hint) in (typing.Union, types.UnionType)


def env_value(name: str) -> str:
    """A variable named by the config (``password_env = "..."``): from ``.env``
    first, then from the process environment."""

    if not name:
        return ""
    value = app.config.load_env_values().get(name)
    if value is None:
        value = os.environ.get(name, "")
    return value.strip()
