import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


# The browser's id for the shared items it saved ("owner-" + a UUID). It is
# stored with every item, so its length is bounded like the rest of the item.
OWNER_ID_MAX_LENGTH = 128
# Generous limits for what a person types or edits; a request over them is a 422.
QUESTION_MAX_LENGTH = 20_000
PROMPT_MAX_LENGTH = 32_000
HISTORY_CONTENT_MAX_LENGTH = 32_000


class RerankRequest(BaseModel):
    """The optional reranker stage. None: the server's ``[reranker]`` default."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    weight: float | None = Field(default=None, ge=0.0, le=1.0)
    candidates: int | None = Field(default=None, ge=1, le=500)


class RetrievalRequest(BaseModel):
    """Where and how a request retrieves.

    ``retriever`` is the id of a ``[[retrievers]]`` entry and ``collection``
    that retriever's own collection id (None for a retriever that is one
    corpus). Both None: the WP's default collection. ``options`` are checked
    against the retriever type's descriptors; a missing one is the
    retriever's configured default.
    """

    model_config = ConfigDict(extra="forbid")

    retriever: str | None = None
    collection: str | None = None
    top_k: int | None = Field(default=None, ge=0, le=50)
    options: dict[str, Any] = Field(default_factory=dict)
    rerank: RerankRequest = Field(default_factory=RerankRequest)


class RetrieveRequest(BaseModel):
    # A field the server does not know is an error, not silently ignored: an
    # old client's retrieval fields would otherwise fall back to the defaults.
    model_config = ConfigDict(extra="forbid")

    question: str = Field(max_length=QUESTION_MAX_LENGTH)
    retrieval_query: str | None = None
    wp_id: str | None = None
    retrieval: RetrievalRequest = Field(default_factory=RetrievalRequest)
    prompt_preset_id: str | None = None
    # Display only: the saved history entry's label.
    prompt_preset_name: str | None = None
    query_transform_ms: int | None = Field(default=None, ge=0)
    query_transform_kind: Literal["llm", "other"] | None = None


def _nonblank_question(value: str) -> str:
    if not value.strip():
        raise ValueError("The question must not be empty.")
    return value


class ChatRequest(BaseModel):
    # As RetrieveRequest: unknown fields are refused.
    model_config = ConfigDict(extra="forbid")

    question: str = Field(max_length=QUESTION_MAX_LENGTH)
    retrieval_query: str | None = None
    use_retrieval_query_for_answer: bool = False
    wp_id: str | None = None
    # False is "Bez zdrojů": no retrieval, the same as top_k=0.
    use_sources: bool = True
    rewrite_query_for_retrieval: bool = False
    # Generic {placeholderName: value} map for the parameter placeholders the
    # selected prompt uses (select -> chosen option name; text -> typed string).
    selections: dict[str, str] = Field(default_factory=dict)
    # Inline placeholder defs for the selected prompt (built-in or preset),
    # highest-precedence source in resolution. Populated by the frontend from the
    # selected prompt's inline ``placeholders`` map.
    placeholder_defs: dict[str, Any] | None = None
    system_prompt: str | None = Field(default=None, max_length=PROMPT_MAX_LENGTH)
    user_prompt_template: str | None = Field(default=None, max_length=PROMPT_MAX_LENGTH)
    conversation_history: list[dict[str, str]] = Field(default_factory=list)
    conversation_summary: str | None = None
    admin_password: str | None = None
    context_window_tokens: int | None = Field(default=None, ge=1024)
    output_token_budget_short: int | None = Field(default=None, ge=64)
    output_token_budget_medium: int | None = Field(default=None, ge=64)
    output_token_budget_long: int | None = Field(default=None, ge=64)
    min_prompt_chunks: int | None = Field(default=None, ge=0, le=20)
    token_budget_safety_margin: float | None = Field(default=None, ge=0.0, le=0.5)
    conversation_summary_trigger_tokens: int | None = Field(default=None, ge=256)
    # One of the effort values the selected model declares in
    # data/models.json; anything else is ignored server-side.
    reasoning_effort: str | None = Field(default=None, max_length=32)
    retrieval: RetrievalRequest = Field(default_factory=RetrievalRequest)
    llm_provider: str | None = None
    model: str | None = None
    llm_base_url: str | None = None
    llm_api_key: str | None = None
    prompt_preset_id: str | None = None
    # Display only: the saved history entry's label.
    prompt_preset_name: str | None = None
    query_transform_ms: int | None = Field(default=None, ge=0)
    query_transform_kind: Literal["llm", "other"] | None = None
    # Generate a fresh answer even when the answer cache has one ("Vygenerovat
    # znovu"); the new answer replaces the cached one.
    bypass_cache: bool = False

    @field_validator("question")
    @classmethod
    def _question_not_blank(cls, value: str) -> str:
        return _nonblank_question(value)

    @field_validator("conversation_history")
    @classmethod
    def _history_not_oversized(cls, value: list[dict[str, str]]) -> list[dict[str, str]]:
        for turn in value:
            if len(turn.get("content") or "") > HISTORY_CONTENT_MAX_LENGTH:
                raise ValueError("A conversation message is too long.")
        return value


class OptionDef(BaseModel):
    name: str
    label: str
    text: str = ""


class InlinePlaceholderDef(BaseModel):
    label: str
    kind: Literal["select", "text"] = "text"
    help: str | None = None
    default: str = ""
    options: list[OptionDef] = Field(default_factory=list)


class QueryTransformAction(BaseModel):
    id: str
    label: str = ""
    description: str
    type: Literal["lindat", "llm"]
    model: str | None = None
    source_language: str | None = None
    target_language: str | None = None
    prompt_template: str | None = None
    use_transformed_for_answer: bool = False


class QueryTransformConfig(BaseModel):
    enabled: bool = False
    auto_apply: bool = True
    actions: list[QueryTransformAction] = Field(default_factory=list)
    default_action: str | None = None


class PromptPreset(BaseModel):
    id: str
    name: str
    wp_id: str
    note: str = ""
    system_prompt: str = Field(max_length=PROMPT_MAX_LENGTH)
    user_prompt_template: str = Field(max_length=PROMPT_MAX_LENGTH)
    placeholders: dict[str, InlinePlaceholderDef] = Field(default_factory=dict)
    query_transform: QueryTransformConfig | None = None
    mine: bool = False
    updated_at: str | None = None


class PromptPresetSaveRequest(BaseModel):
    id: str | None = None
    name: str
    wp_id: str | None = None
    note: str = ""
    system_prompt: str = Field(max_length=PROMPT_MAX_LENGTH)
    user_prompt_template: str = Field(max_length=PROMPT_MAX_LENGTH)
    placeholders: dict[str, InlinePlaceholderDef] = Field(default_factory=dict)
    query_transform: QueryTransformConfig | None = None
    owner_id: str | None = Field(default=None, max_length=OWNER_ID_MAX_LENGTH)
    admin_password: str | None = None


class BuiltinPromptOverride(BaseModel):
    prompt_id: str
    query_transform: QueryTransformConfig


class BuiltinPromptOverrideSaveRequest(BaseModel):
    query_transform: QueryTransformConfig
    admin_password: str | None = None


class SharedHistoryItem(BaseModel):
    id: str
    mine: bool = False
    author_name: str = ""
    note: str = ""
    question: str = ""
    answer: str = ""
    reasoning: str = ""
    mode: str = ""
    settings: dict[str, Any] = Field(default_factory=dict)
    sources: list[Any] = Field(default_factory=list)
    retrieved_chunks: list[Any] = Field(default_factory=list)
    source_count: int = 0
    created_at: str = ""
    shared_at: str = ""
    model_used: str | None = None
    upstream_model: str | None = None
    response_time_seconds: float | None = None
    token_budget: dict[str, Any] | None = None
    visibility: Literal["listed", "link"] = "listed"
    note_edited_at: str | None = None


_SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.\-]*:")
_SOURCE_URL_KEYS = ("url", "document_url", "source_url")
_PAGE_RE = re.compile(r"[\w.\-\u2013, ]{1,32}")
SHARED_LIST_MAX_ITEMS = 500


def _is_web_url(value: Any) -> bool:
    """True for http(s) and scheme-less (relative) URLs; false for javascript:, data: ..."""

    if not isinstance(value, str):
        return False
    # Browsers ignore whitespace and control characters inside a scheme.
    compact = "".join(ch for ch in value if ord(ch) > 32).lower()
    return not _SCHEME_RE.match(compact) or compact.startswith(("http:", "https:"))


def sanitize_source_fields(entry: Any) -> Any:
    """Drop unsafe link and page values from a shared source or chunk metadata.

    Other fields, including unknown ones, are kept verbatim; the browser escapes
    them, but links and page numbers end up in markup attributes and text.
    """

    if not isinstance(entry, dict):
        return entry
    cleaned = dict(entry)
    for key in _SOURCE_URL_KEYS:
        if key in cleaned and cleaned[key] is not None and not _is_web_url(cleaned[key]):
            cleaned[key] = None
    page = cleaned.get("page_number")
    if page is not None and not isinstance(page, (int, float)) and not (
        isinstance(page, str) and _PAGE_RE.fullmatch(page)
    ):
        cleaned["page_number"] = None
    return cleaned


class SharedHistorySaveRequest(BaseModel):
    owner_id: str = Field(default="", max_length=OWNER_ID_MAX_LENGTH)
    author_name: str = Field(default="", max_length=200)
    note: str = ""
    question: str = ""
    answer: str = ""
    reasoning: str = ""
    mode: str = Field(default="", max_length=32)
    settings: dict[str, Any] = Field(default_factory=dict)
    sources: list[Any] = Field(default_factory=list, max_length=SHARED_LIST_MAX_ITEMS)
    retrieved_chunks: list[Any] = Field(default_factory=list, max_length=SHARED_LIST_MAX_ITEMS)
    source_count: int = 0
    created_at: str = ""
    model_used: str | None = None
    upstream_model: str | None = None
    response_time_seconds: float | None = None
    token_budget: dict[str, Any] | None = None
    visibility: Literal["listed", "link"] = "listed"

    @field_validator("sources")
    @classmethod
    def _clean_sources(cls, value: list[Any]) -> list[Any]:
        return [sanitize_source_fields(entry) for entry in value]

    @field_validator("retrieved_chunks")
    @classmethod
    def _clean_chunks(cls, value: list[Any]) -> list[Any]:
        cleaned = []
        for chunk in value:
            if isinstance(chunk, dict) and isinstance(chunk.get("metadata"), dict):
                chunk = {**chunk, "metadata": sanitize_source_fields(chunk["metadata"])}
            cleaned.append(chunk)
        return cleaned


class SharedHistoryUpdateRequest(BaseModel):
    # Omitted fields are left unchanged.
    visibility: Literal["listed", "link"] | None = None
    note: str | None = None
    owner_id: str = Field(default="", max_length=OWNER_ID_MAX_LENGTH)
    admin_password: str = ""


class Placeholder(BaseModel):
    name: str
    label: str
    kind: Literal["select", "text"] = "text"
    help: str | None = None
    default: str = ""
    options: list[OptionDef] = Field(default_factory=list)
    mine: bool = False
    updated_at: str | None = None


class PlaceholderSaveRequest(BaseModel):
    name: str
    label: str
    kind: Literal["select", "text"] = "text"
    help: str | None = None
    default: str = ""
    options: list[OptionDef] = Field(default_factory=list)
    owner_id: str | None = Field(default=None, max_length=OWNER_ID_MAX_LENGTH)
    admin_password: str | None = None


class UnlockRequest(BaseModel):
    password: str


class UnlockResponse(BaseModel):
    unlocked: bool


class LoginRequest(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=1024)
    owner_id: str | None = Field(default=None, max_length=OWNER_ID_MAX_LENGTH)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(max_length=1024)
    new_password: str = Field(max_length=1024)


class PasswordResetRequest(BaseModel):
    password: str = Field(max_length=1024)


class UserUpdateRequest(BaseModel):
    status: Literal["active", "pending", "disabled"] | None = None
    is_admin: bool | None = None


class RegistrationModeRequest(BaseModel):
    mode: Literal["open", "approval", "closed"]


class PrefsRequest(BaseModel):
    """Only the fields sent are changed."""

    history_mode: Literal["server", "browser", "none"] | None = None
    author_name: str | None = Field(default=None, max_length=200)


class HistoryEntryRequest(BaseModel):
    entry: dict[str, Any]


class HistoryImportRequest(BaseModel):
    history: list[dict[str, Any]] = Field(default_factory=list)
    conversations: list[dict[str, Any]] = Field(default_factory=list)


class QueryTransformRequest(BaseModel):
    question: str = Field(min_length=1, max_length=10000)
    wp_id: str | None = None
    prompt_preset_id: str | None = None
    action_id: str | None = None
    action: QueryTransformAction | None = None
    instruction: str | None = Field(default=None, max_length=10000)
    llm_provider: str | None = None
    model: str | None = None
    llm_base_url: str | None = None
    llm_api_key: str | None = None
    admin_password: str | None = None


class QueryTransformResponse(BaseModel):
    original_question: str
    transformed_query: str
    action_id: str
    action_type: Literal["lindat", "llm"]
    # LLM transforms are cached (see AnswerCache.get_transform); None when not.
    cache_key: str | None = None
    cache_hit: bool = False


class Source(BaseModel):
    citation_id: str
    chunk_id: str
    source_kind: str | None = None
    title: str | None = None
    source_path: str | None = None
    source_path_display: str | None = None
    page_number: int | None = None
    url: str | None = None
    document_url: str | None = None
    source_url: str | None = None
    source_name: str | None = None
    source_citation: str | None = None
    score: float | None = None


class RetrievedChunk(BaseModel):
    citation_id: str
    chunk_id: str
    text: str
    metadata: dict[str, Any]
    score: float
    dense_score: float | None = None
    bm25_score: float | None = None
    rerank_score: float | None = None


class TokenBudgetMetadata(BaseModel):
    context_window_tokens: int
    usable_input_tokens: int
    reserved_output_tokens: int
    # Residual of context window − output reserve − usable input, so the
    # subtraction rendered in the UI adds up.
    safety_margin_tokens: int = 0
    safety_margin_ratio: float = 0.0
    estimated_non_source_tokens: int
    # All retrieved chunks at their original length, before prompt-budget
    # trimming and omission. Informational only; it is not part of the sent
    # input total.
    estimated_retrieved_source_tokens: int = 0
    estimated_source_tokens: int
    estimated_conversation_history_tokens: int = 0
    conversation_history_message_count: int = 0
    conversation_history_used_message_count: int = 0
    conversation_history_omitted_message_count: int = 0
    effective_conversation_trigger_tokens: int = 0
    conversation_summary_trigger_messages: int = 16
    estimated_total_input_tokens: int = 0
    used_chunk_count: int
    omitted_chunk_count: int
    trimmed_chunk_count: int
    conversation_summary_used: bool = False


class RetrieveResponse(BaseModel):
    question: str
    original_question: str | None = None
    retrieval_query: str | None = None
    retrieved_chunks: list[RetrievedChunk]
    baseline_chunks: list[RetrievedChunk] = Field(default_factory=list)


class ChatResponse(BaseModel):
    answer: str
    original_question: str | None = None
    retrieval_query: str | None = None
    answer_question: str | None = None
    retrieval_query_was_rewritten: bool = False
    retrieval_query_rewrite_attempted: bool = False
    retrieval_query_rewrite_skip_reason: Literal[
        "disabled", "empty_question", "no_conversation_history", "question_too_long", "no_sources"
    ] | None = None
    sources: list[Source]
    retrieved_chunks: list[RetrievedChunk]
    used_chunks: list[RetrievedChunk] = Field(default_factory=list)
    omitted_chunks: list[RetrievedChunk] = Field(default_factory=list)
    baseline_chunks: list[RetrievedChunk] = Field(default_factory=list)
    token_budget: TokenBudgetMetadata | None = None
    chunk_budget_warnings: list[str] = Field(default_factory=list)
    conversation_summary: str | None = None
    # How many of the uploaded history messages this turn folded into the
    # summary. The client drops that many so the next upload is smaller.
    conversation_folded_message_count: int = 0
    # Reasoning traces the model returned, if any. Shown collapsed rather than
    # discarded — some models cannot be told to stop reasoning.
    reasoning: str = ""
    model: str
    upstream_model: str | None = None
    response_time_seconds: float
    rerank_time_seconds: float | None = None
    generation_time_seconds: float | None = None
    # Why the provider ended the answer; anything but "stop" means it was cut.
    finish_reason: str | None = None
    # Whether the answer came from the answer cache, and the key it has there
    # (None when this request's answer is not cached at all).
    cache_hit: bool = False
    cache_key: str | None = None


class HealthResponse(BaseModel):
    status: str


class AnswerCacheFilter(BaseModel):
    """Which entries of the admin Cache dialog a list or bulk delete covers."""

    wp_id: str | None = None
    llm_provider: str | None = None
    model: str | None = None
    pinned: bool | None = None
    stale: bool | None = None
    q: str | None = None
    prompt_preset_id: str | None = None
    # An msearch collection id, or "__no_sources__" for answers without sources.
    collection: str | None = None


class AnswerCachePinRequest(BaseModel):
    pinned: bool


class AnswerCacheWarmRequest(BaseModel):
    """A warming run of the admin Cache dialog, with the options of
    scripts/warm_cache.py; questions are "prepared" or a list."""

    wp: list[str] = Field(default_factory=lambda: ["all"], max_length=100)
    questions: Literal["prepared"] | list[str] = "prepared"
    profile: list[str] = Field(default_factory=lambda: ["default"], max_length=100)
    provider: str | None = None
    model: list[str] = Field(default_factory=list, max_length=100)
    # An msearch collection id of the (single) WP, "__no_sources__" for
    # "Bez zdrojů", or empty for each WP's default collection.
    collection: str = Field(default="", max_length=200)
    force: bool = False
    concurrency: int = Field(default=4, ge=1, le=20)
    # Only count the requests.
    dry_run: bool = False
