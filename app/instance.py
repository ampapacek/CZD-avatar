"""The instance config: what this server offers, loaded from one TOML file.

The code knows no specific WP, retriever or LLM provider. Each server points
``INSTANCE_CONFIG_PATH`` at a TOML file that lists its LLM providers and their
models, its retrievers, the optional reranker, and its WPs: their built-in (read-only) prompts, the collections they
search, their prepared questions and an optional provider restriction. What the
file defines is what the server offers. ``instance.example.toml`` in the repo
root documents every field.

A retriever's own settings are read by its type (``app.retrieval.registry``);
this module knows only ``id`` and ``type``. The ``[[providers]]`` tables are
read by ``app.llm.config``.

Shared and local prompt presets reference a WP through ``wp_id``.
"""

from __future__ import annotations

import tomllib
from collections.abc import Mapping
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from app.chat.prompts import OptionDef, PlaceholderDef
from app.llm.config import ProviderConfigError, ProviderEntry, parse_providers
from app.retrieval import reranker as reranker_config
from app.retrieval.config import RetrieverConfigError
from app.retrieval.registry import RETRIEVER_TYPES, RetrieverEntry, RetrieverType


INSTANCE_CONFIG_HELP = (
    "Set INSTANCE_CONFIG_PATH in .env to this server's instance config file "
    "(for example data/instances/<server>.toml). Start from instance.example.toml "
    "in the repo root; it documents every field."
)


class InstanceConfigError(ValueError):
    """The instance config file is missing or invalid."""


@dataclass(frozen=True)
class BuiltInPrompt:
    """A read-only prompt shipped with a WP.

    The body uses the same finalized preset shape as saved presets: a full
    ``system_prompt`` (``{length}`` stays as the one orthogonal placeholder) and
    a ``user_prompt_template``. An optional inline ``placeholders`` map overrides
    global placeholder defs wholesale (highest precedence in resolution).
    """

    id: str
    name: str
    system_prompt: str
    user_prompt_template: str
    placeholders: dict[str, PlaceholderDef] = field(default_factory=dict)


@dataclass(frozen=True)
class WPCollection:
    """A document collection a WP may search: a retriever and, for a retriever
    that holds several, the retriever's own id of the collection.

    These are the offline fallback / default selection; at runtime the live list
    of every collection whose name starts with the WP's ``collection_prefix``
    replaces them (see ``group_collections_by_prefix``).
    """

    id: str
    label: str
    retriever: str
    remote_id: str = ""


@dataclass(frozen=True)
class WPConfig:
    id: str
    label: str
    description: str
    builtin_prompts: list[BuiltInPrompt]
    default_prompt_id: str
    collections: list[WPCollection]
    default_collection_id: str
    # Live mSearch collections named ``<collection_prefix>-...`` belong to this WP.
    collection_prefix: str = ""
    questions: list[str] = field(default_factory=list)
    placeholders: dict[str, PlaceholderDef] = field(default_factory=dict)
    # None: any provider. Otherwise the ids of the only LLM providers that may
    # receive this WP's collection content. Backend policy and the frontend
    # collection selector both read it.
    allowed_providers: list[str] | None = None


@dataclass(frozen=True)
class LinkRewrite:
    """Point source links that start with ``from_prefix`` at ``to_prefix``.

    Used when the stored document URLs need a login and a public (read-only)
    link to the same files exists. See ``app.retrieval.links``.
    """

    from_prefix: str
    to_prefix: str


@dataclass(frozen=True)
class RetrievalDefaults:
    """The ``[retrieval]`` table."""

    # How many snippets a request gets when it does not say.
    top_k: int = 10


DEFAULT_APP_TITLE = "CZD-Avatar"


@dataclass(frozen=True)
class InstanceConfig:
    wps: list[WPConfig]
    # Shown in the page title and the header.
    app_title: str = DEFAULT_APP_TITLE
    providers: tuple[ProviderEntry, ...] = ()
    # The provider a request gets when it names none; "" means the first one.
    default_provider: str = ""
    retrievers: list[RetrieverEntry] = field(default_factory=list)
    retrieval: RetrievalDefaults = field(default_factory=RetrievalDefaults)
    # None: no reranker on this server.
    reranker: reranker_config.RerankerConfig | None = None
    # Whether the shared presets from PROMPT_PRESETS_PATH are offered.
    shared_presets: bool = True
    link_rewrites: list[LinkRewrite] = field(default_factory=list)
    source: str = ""

    def retriever(self, retriever_id: str) -> RetrieverEntry | None:
        return next((entry for entry in self.retrievers if entry.id == retriever_id), None)

    def provider(self, provider_id: str) -> ProviderEntry | None:
        return next((entry for entry in self.providers if entry.id == provider_id), None)


# --- loading and validation -------------------------------------------------

_TOP_KEYS = {
    "app_title",
    "default_provider",
    "providers",
    "shared_presets",
    "link_rewrites",
    "retrieval",
    "retrievers",
    "reranker",
    "wps",
}
_RETRIEVAL_KEYS = {"top_k"}
_LINK_REWRITE_KEYS = {"from", "to"}
_WP_KEYS = {
    "id",
    "label",
    "description",
    "collection_prefix",
    "default_prompt",
    "default_collection",
    "allowed_providers",
    "questions",
    "placeholders",
    "collections",
    "prompts",
}
_COLLECTION_KEYS = {"id", "label", "retriever", "remote_id"}
_PROMPT_KEYS = {"id", "name", "system_prompt", "user_prompt_template", "placeholders"}
_PLACEHOLDER_KEYS = {"label", "kind", "help", "default", "options"}
_OPTION_KEYS = {"name", "label", "text"}


def load_instance_config(path: str | Path | None) -> InstanceConfig:
    """Read and validate an instance config file; raise InstanceConfigError."""

    if path is None or str(path).strip() in {"", "."}:
        raise InstanceConfigError(f"No instance config is set. {INSTANCE_CONFIG_HELP}")
    file = Path(path)
    if not file.is_file():
        raise InstanceConfigError(f"Instance config {file} was not found. {INSTANCE_CONFIG_HELP}")
    try:
        data = tomllib.loads(file.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, tomllib.TOMLDecodeError) as exc:
        raise InstanceConfigError(f"Instance config {file} could not be read: {exc}") from exc
    try:
        return parse_instance_config(data, source=str(file))
    except InstanceConfigError as exc:
        raise InstanceConfigError(f"Instance config {file}: {exc}") from exc


def parse_instance_config(
    data: dict[str, Any],
    source: str = "",
    types: Mapping[str, RetrieverType] = RETRIEVER_TYPES,
) -> InstanceConfig:
    _check_keys(data, _TOP_KEYS, "top level")
    shared_presets = data.get("shared_presets", True)
    if not isinstance(shared_presets, bool):
        raise InstanceConfigError("shared_presets must be true or false.")
    app_title = _optional_str(data, "app_title", "top level") or DEFAULT_APP_TITLE
    try:
        providers = parse_providers(data.get("providers"))
    except ProviderConfigError as exc:
        raise InstanceConfigError(str(exc)) from None
    provider_ids = [provider.id for provider in providers]
    default_provider = _optional_str(data, "default_provider", "top level")
    if default_provider and default_provider not in provider_ids:
        raise InstanceConfigError(f"default_provider '{default_provider}' is not a [[providers]] id.")
    retrievers = [
        _parse_retriever(raw, index, types) for index, raw in enumerate(_table_list(data, "retrievers", "top level"))
    ]
    if not retrievers:
        raise InstanceConfigError("define at least one [[retrievers]] table.")
    _check_unique([entry.id for entry in retrievers], "retriever id")
    raw_wps = data.get("wps")
    if not isinstance(raw_wps, list) or not raw_wps:
        raise InstanceConfigError("define at least one [[wps]] table.")
    retriever_types = {entry.id: types[entry.type] for entry in retrievers}
    wps = [_parse_wp(raw, index, retriever_types) for index, raw in enumerate(raw_wps)]
    _check_unique([wp.id for wp in wps], "WP id")
    _check_unique([wp.collection_prefix for wp in wps if wp.collection_prefix], "collection_prefix")
    _check_unique([prompt.id for wp in wps for prompt in wp.builtin_prompts], "prompt id")
    for wp in wps:
        unknown = sorted(set(wp.allowed_providers or []) - set(provider_ids))
        if unknown:
            raise InstanceConfigError(
                f"WP {wp.id} allowed_providers names provider(s) {', '.join(unknown)} "
                "that no [[providers]] table defines."
            )
    link_rewrites = [
        _parse_link_rewrite(item, f"link_rewrites[{i}]")
        for i, item in enumerate(_table_list(data, "link_rewrites", "top level"))
    ]
    _check_unique([rewrite.from_prefix for rewrite in link_rewrites], "link_rewrites from")
    return InstanceConfig(
        wps=wps,
        app_title=app_title,
        providers=providers,
        default_provider=default_provider,
        retrievers=retrievers,
        retrieval=_parse_retrieval(data.get("retrieval", {})),
        reranker=_parse_reranker(data.get("reranker")),
        shared_presets=shared_presets,
        link_rewrites=link_rewrites,
        source=source,
    )


def _parse_retriever(raw: Any, index: int, types: Mapping[str, RetrieverType]) -> RetrieverEntry:
    where = f"retrievers[{index}]"
    if not isinstance(raw, dict):
        raise InstanceConfigError(f"{where} must be a table.")
    retriever_id = _required_str(raw, "id", where)
    where = f"retriever {retriever_id}"
    retriever_type = _required_str(raw, "type", where)
    if retriever_type not in types:
        raise InstanceConfigError(
            f"{where} has the unknown type '{retriever_type}' (known: {', '.join(sorted(types))})."
        )
    settings = {key: value for key, value in raw.items() if key not in {"id", "type"}}
    try:
        config = types[retriever_type].parse_config(settings)
    except RetrieverConfigError as exc:
        raise InstanceConfigError(f"{where}: {exc}") from None
    return RetrieverEntry(id=retriever_id, type=retriever_type, config=config)


def _parse_retrieval(raw: Any) -> RetrievalDefaults:
    if not isinstance(raw, dict):
        raise InstanceConfigError("[retrieval] must be a table.")
    _check_keys(raw, _RETRIEVAL_KEYS, "[retrieval]")
    top_k = raw.get("top_k", RetrievalDefaults.top_k)
    if not isinstance(top_k, int) or isinstance(top_k, bool) or top_k < 0:
        raise InstanceConfigError("[retrieval] top_k must be a whole number, 0 or more.")
    return RetrievalDefaults(top_k=top_k)


def _parse_reranker(raw: Any) -> reranker_config.RerankerConfig | None:
    if raw is None:
        return None
    try:
        return reranker_config.parse_config(raw)
    except RetrieverConfigError as exc:
        raise InstanceConfigError(f"[reranker]: {exc}") from None


def _parse_link_rewrite(raw: Any, where: str) -> LinkRewrite:
    if not isinstance(raw, dict):
        raise InstanceConfigError(f"{where} must be a table.")
    _check_keys(raw, _LINK_REWRITE_KEYS, where)
    return LinkRewrite(from_prefix=_required_str(raw, "from", where), to_prefix=_required_str(raw, "to", where))


def _parse_wp(raw: Any, index: int, retriever_types: Mapping[str, RetrieverType]) -> WPConfig:
    where = f"wps[{index}]"
    if not isinstance(raw, dict):
        raise InstanceConfigError(f"{where} must be a table.")
    wp_id = _required_str(raw, "id", where)
    where = f"WP {wp_id}"
    _check_keys(raw, _WP_KEYS, where)
    prompts = [_parse_prompt(item, f"{where} prompts[{i}]") for i, item in enumerate(_table_list(raw, "prompts", where))]
    if not prompts:
        raise InstanceConfigError(f"{where} needs at least one [[wps.prompts]].")
    collections = [
        _parse_collection(item, f"{where} collections[{i}]", retriever_types)
        for i, item in enumerate(_table_list(raw, "collections", where))
    ]
    if not collections:
        raise InstanceConfigError(f"{where} needs at least one [[wps.collections]].")
    _check_unique([collection.id for collection in collections], f"{where} collection id")
    default_prompt = _optional_str(raw, "default_prompt", where) or prompts[0].id
    if default_prompt not in {prompt.id for prompt in prompts}:
        raise InstanceConfigError(f"{where} default_prompt '{default_prompt}' is not one of its prompts.")
    default_collection = _optional_str(raw, "default_collection", where) or collections[0].id
    if default_collection not in {collection.id for collection in collections}:
        raise InstanceConfigError(f"{where} default_collection '{default_collection}' is not one of its collections.")
    questions = raw.get("questions", [])
    if not isinstance(questions, list) or not all(isinstance(item, str) for item in questions):
        raise InstanceConfigError(f"{where} questions must be a list of strings.")
    allowed = raw.get("allowed_providers")
    if allowed is not None:
        if not isinstance(allowed, list) or not allowed or not all(isinstance(item, str) and item.strip() for item in allowed):
            raise InstanceConfigError(f"{where} allowed_providers must be a non-empty list of provider ids.")
        allowed = [item.strip().lower() for item in allowed]
    collection_prefix = _optional_str(raw, "collection_prefix", where).lower()
    if "-" in collection_prefix:
        raise InstanceConfigError(f"{where} collection_prefix must not contain '-' (it is the part before the first '-').")
    return WPConfig(
        id=wp_id,
        label=_optional_str(raw, "label", where) or wp_id,
        description=_optional_str(raw, "description", where),
        builtin_prompts=prompts,
        default_prompt_id=default_prompt,
        collections=collections,
        default_collection_id=default_collection,
        collection_prefix=collection_prefix,
        questions=[item.strip() for item in questions if item.strip()],
        placeholders=_parse_placeholders(raw.get("placeholders"), where),
        allowed_providers=allowed,
    )


def _parse_prompt(raw: Any, where: str) -> BuiltInPrompt:
    if not isinstance(raw, dict):
        raise InstanceConfigError(f"{where} must be a table.")
    _check_keys(raw, _PROMPT_KEYS, where)
    prompt_id = _required_str(raw, "id", where)
    where = f"{where} ({prompt_id})"
    return BuiltInPrompt(
        id=prompt_id,
        name=_required_str(raw, "name", where),
        # Kept verbatim: no stripping, the text is what the model gets.
        system_prompt=_required_text(raw, "system_prompt", where),
        user_prompt_template=_required_text(raw, "user_prompt_template", where),
        placeholders=_parse_placeholders(raw.get("placeholders"), where),
    )


def _parse_collection(raw: Any, where: str, retriever_types: Mapping[str, RetrieverType]) -> WPCollection:
    if not isinstance(raw, dict):
        raise InstanceConfigError(f"{where} must be a table.")
    _check_keys(raw, _COLLECTION_KEYS, where)
    collection_id = _required_str(raw, "id", where)
    where = f"{where} ({collection_id})"
    retriever = _required_str(raw, "retriever", where)
    if retriever not in retriever_types:
        raise InstanceConfigError(f"{where} names the retriever '{retriever}', which no [[retrievers]] table defines.")
    if retriever_types[retriever].needs_remote_id:
        remote_id = _required_str(raw, "remote_id", where)
    else:
        remote_id = _optional_str(raw, "remote_id", where)
        if remote_id:
            raise InstanceConfigError(f"{where}: the retriever '{retriever}' is one corpus and takes no remote_id.")
    return WPCollection(
        id=collection_id,
        label=_optional_str(raw, "label", where) or collection_id,
        retriever=retriever,
        remote_id=remote_id,
    )


def _parse_placeholders(raw: Any, where: str) -> dict[str, PlaceholderDef]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise InstanceConfigError(f"{where} placeholders must be a table.")
    result: dict[str, PlaceholderDef] = {}
    for name, item in raw.items():
        item_where = f"{where} placeholder {name}"
        if not isinstance(item, dict):
            raise InstanceConfigError(f"{item_where} must be a table.")
        _check_keys(item, _PLACEHOLDER_KEYS, item_where)
        kind = _optional_str(item, "kind", item_where) or "text"
        if kind not in {"select", "text"}:
            raise InstanceConfigError(f"{item_where} kind must be 'select' or 'text'.")
        options: list[OptionDef] = []
        for i, option in enumerate(_table_list(item, "options", item_where)):
            option_where = f"{item_where} options[{i}]"
            if not isinstance(option, dict):
                raise InstanceConfigError(f"{option_where} must be a table.")
            _check_keys(option, _OPTION_KEYS, option_where)
            option_name = _required_str(option, "name", option_where)
            options.append(
                OptionDef(
                    name=option_name,
                    label=_optional_str(option, "label", option_where) or option_name,
                    text=_optional_text(option, "text", option_where),
                )
            )
        result[str(name)] = PlaceholderDef(
            label=_optional_str(item, "label", item_where) or str(name),
            kind=kind,
            help=_optional_str(item, "help", item_where) or None,
            default=_optional_text(item, "default", item_where),
            options=options if kind == "select" else [],
        )
    return result


def _check_keys(raw: dict[str, Any], allowed: set[str], where: str) -> None:
    unknown = sorted(set(raw) - allowed)
    if unknown:
        raise InstanceConfigError(f"{where}: unknown key(s) {', '.join(unknown)}.")


def _check_unique(values: list[str], what: str) -> None:
    seen: set[str] = set()
    for value in values:
        if value in seen:
            raise InstanceConfigError(f"duplicate {what} '{value}'.")
        seen.add(value)


def _table_list(raw: dict[str, Any], key: str, where: str) -> list[Any]:
    value = raw.get(key, [])
    if not isinstance(value, list):
        raise InstanceConfigError(f"{where} {key} must be a list of tables.")
    return value


def _required_str(raw: dict[str, Any], key: str, where: str) -> str:
    value = _optional_str(raw, key, where)
    if not value:
        raise InstanceConfigError(f"{where} needs a non-empty '{key}'.")
    return value


def _optional_str(raw: dict[str, Any], key: str, where: str) -> str:
    return _optional_text(raw, key, where).strip()


def _required_text(raw: dict[str, Any], key: str, where: str) -> str:
    value = _optional_text(raw, key, where)
    if not value.strip():
        raise InstanceConfigError(f"{where} needs a non-empty '{key}'.")
    return value


def _optional_text(raw: dict[str, Any], key: str, where: str) -> str:
    value = raw.get(key, "")
    if not isinstance(value, str):
        raise InstanceConfigError(f"{where} '{key}' must be a string.")
    return value


# --- the active instance ----------------------------------------------------

_instance: InstanceConfig | None = None


def set_instance_config(config: InstanceConfig | None) -> InstanceConfig | None:
    """Make ``config`` the active instance; return the previous one."""

    global _instance
    previous = _instance
    _instance = config
    return previous


def instance_config() -> InstanceConfig:
    if _instance is None:
        raise RuntimeError(f"The instance config has not been loaded. {INSTANCE_CONFIG_HELP}")
    return _instance


def load_wp_configs() -> list[WPConfig]:
    return list(instance_config().wps)


def get_wp_config(wp_id: str) -> WPConfig | None:
    return next((wp for wp in instance_config().wps if wp.id == wp_id), None)


def default_wp_id() -> str:
    return instance_config().wps[0].id


def is_valid_wp_id(wp_id: str) -> bool:
    return get_wp_config(wp_id) is not None


def resolve_wp_id(wp_id: str | None) -> str:
    """Return a valid WP id, falling back to the default for unknown/empty ids."""

    candidate = (wp_id or "").strip()
    return candidate if is_valid_wp_id(candidate) else default_wp_id()


def link_rewrites() -> list[LinkRewrite]:
    """The active instance's link rewrites; none when no instance is loaded."""

    return list(_instance.link_rewrites) if _instance is not None else []


def shared_presets_enabled() -> bool:
    return instance_config().shared_presets


def builtin_prompt_names() -> dict[str, str]:
    return {prompt.id: prompt.name for wp in instance_config().wps for prompt in wp.builtin_prompts}


def wp_public_payload() -> list[dict[str, Any]]:
    """Serialize WP configs for the API (``/settings``)."""

    return [asdict(wp) for wp in instance_config().wps]


def wp_collection_prefixes() -> set[str]:
    return {wp.collection_prefix for wp in instance_config().wps if wp.collection_prefix}


def group_collections_by_prefix(
    collections: list[dict[str, str]],
    prefixes: set[str],
) -> dict[str, list[dict[str, str]]]:
    """A retriever's live collections grouped by WP collection prefix, newest first.

    A collection named ``<prefix>-...`` belongs to the WP with that
    ``collection_prefix``; the others are left out.
    """

    grouped: dict[str, list[dict[str, str]]] = {}
    for collection in collections:
        prefix = collection["collection_name"].split("-", 1)[0].lower()
        if prefix in prefixes:
            grouped.setdefault(prefix, []).append(collection)
    for entries in grouped.values():
        # Newest first so the default selection lands on the latest version.
        entries.sort(key=lambda entry: entry["last_modified"], reverse=True)
    return grouped


def wp_collection_prefix(wp_id: str | None) -> str:
    wp = get_wp_config((wp_id or "").strip())
    return wp.collection_prefix if wp else ""


def wp_allowed_providers(wp_id: str | None) -> list[str] | None:
    wp = get_wp_config((wp_id or "").strip())
    return wp.allowed_providers if wp else None


def restricted_collection_prefixes() -> dict[str, list[str]]:
    """Collection-name prefix -> allowed provider ids, for restricted WPs."""

    return {
        wp.collection_prefix: wp.allowed_providers
        for wp in instance_config().wps
        if wp.allowed_providers is not None and wp.collection_prefix
    }


def restricted_remote_collection_ids() -> dict[str, list[str]]:
    """Static fallback remote collection id -> allowed provider ids.

    Live enforcement also folds in the current live collections under the
    restricted WPs' prefixes; this keeps the configured ids restricted even when
    the live list is unavailable.
    """

    return {
        collection.remote_id: wp.allowed_providers
        for wp in instance_config().wps
        if wp.allowed_providers is not None
        for collection in wp.collections
        if collection.remote_id
    }


def default_collection(wp_id: str | None = None) -> WPCollection:
    """The default collection of the WP (of the default WP for an unknown id)."""

    wp = get_wp_config(resolve_wp_id(wp_id))
    return next((item for item in wp.collections if item.id == wp.default_collection_id), wp.collections[0])


def retrieval_top_k() -> int:
    """How many snippets a request gets when it does not say."""

    return instance_config().retrieval.top_k
