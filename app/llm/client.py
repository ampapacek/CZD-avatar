from __future__ import annotations

import ipaddress
import json
import logging
import math
import socket
import threading
import time
from collections.abc import Collection, Iterator, Mapping
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Protocol, runtime_checkable
from urllib.parse import urlparse

import httpx

from app.analytics import bind_context, current_context, emit, endpoint_host, error_code, estimated_tokens, ms

logger = logging.getLogger(__name__)

BUSY_MESSAGE = "Jazykový model je právě vytížený."
RETRY_LATER = "Zkuste to prosím za chvíli znovu."


class LLMBusyError(RuntimeError):
    """No free request slot for a provider with a concurrency cap."""


class _ConcurrencyLimiter:
    """Caps requests in flight per (base URL, API key) within this process.

    Some providers (e-infra's LiteLLM gateway) refuse a request beyond N open
    ones per key with an immediate 429 instead of queueing it. Waiting here for
    a slot turns that into a short delay. The count is per key because that is
    how such a gateway counts, so a user's own key gets its own slots.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._slots: dict[tuple[str, str, int], threading.BoundedSemaphore] = {}

    @contextmanager
    def slot(self, base_url: str, api_key: str | None, limit: int | None, wait: float) -> Iterator[None]:
        if not limit:
            yield
            return
        key = (base_url, api_key or "", limit)
        with self._lock:
            semaphore = self._slots.setdefault(key, threading.BoundedSemaphore(limit))
        if not semaphore.acquire(timeout=wait):
            raise LLMBusyError(f"{BUSY_MESSAGE} {RETRY_LATER}")
        try:
            yield
        finally:
            semaphore.release()


_limiter = _ConcurrencyLimiter()


@dataclass(slots=True)
class LLMGeneration:
    answer: str
    model: str | None = None
    # Reasoning traces the model returned. Kept rather than discarded: some
    # models cannot be told to stop reasoning, and silently dropping the text
    # hides both the cost and what the model was doing.
    reasoning: str = ""


# Providers disagree on the field name for reasoning traces.
REASONING_FIELDS = ("reasoning", "reasoning_content")


def _reasoning_text(payload: dict | None) -> str:
    for field_name in REASONING_FIELDS:
        value = (payload or {}).get(field_name)
        if isinstance(value, str) and value:
            return value
    return ""


def _usage_fields(usage: object) -> dict[str, int | float | None]:
    """What a provider's ``usage`` object reports, as ``upstream_call`` fields.

    ``cost`` is not part of the OpenAI format; some providers (OpenRouter) add
    it. A value that is missing or not a sensible number is None: a cost of 0
    means the provider said the call was free.
    """

    usage = usage if isinstance(usage, dict) else {}

    def number(source: object, name: str) -> int | float | None:
        value = source.get(name) if isinstance(source, dict) else None
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        return value if math.isfinite(value) and value >= 0 else None

    return {
        "input_tokens": number(usage, "prompt_tokens"),
        "cached_input_tokens": number(usage.get("prompt_tokens_details"), "cached_tokens"),
        "output_tokens": number(usage, "completion_tokens"),
        "reasoning_tokens": number(usage.get("completion_tokens_details"), "reasoning_tokens"),
        "cost": number(usage, "cost"),
    }


#: Where a LiteLLM gateway reports the cost of an answer that is not streamed.
COST_HEADER = "x-litellm-response-cost"


def _usage_with_header_cost(usage: object, headers: Mapping[str, str]) -> object:
    """``usage`` with the cost from the response header when it has none itself."""

    usage = usage if isinstance(usage, dict) else {}
    if usage.get("cost") is not None:
        return usage
    try:
        return {**usage, "cost": float(headers[COST_HEADER])}
    except (KeyError, ValueError):
        return usage


ANSWER = "answer"
REASONING = "reasoning"
#: The provider sent something that carries no text (a keep-alive comment, a
#: role or usage chunk). Yielded with empty text so the stream returns control
#: to its caller, which can then close it: a generator can only be closed while
#: it is paused at a yield.
IDLE = "idle"

#: One piece of the stream: ``(ANSWER | REASONING | IDLE, text)``.
StreamChunk = tuple[str, str]


@runtime_checkable
class TokenStream(Protocol):
    """Contract for ``stream_generate`` return values.

    Callers iterate the stream to receive ``(kind, text)`` chunks, then read
    ``upstream_model`` (populated as a side effect of iteration) to learn the
    model the upstream provider actually served. Implementations and test
    doubles must expose both; a bare generator does not satisfy this.

    The two kinds are interleaved as the provider sends them, which in practice
    means a reasoning model emits its whole trace before its first answer token.
    That is exactly why the kinds are yielded rather than the trace being held
    back until the end: waiting is the part the reader most wants to see into.
    ``reasoning_text`` still accumulates the whole trace for the caller that
    wants it in one piece.

    ``IDLE`` chunks carry no text; callers skip them. They exist so that a
    stream which receives only keep-alive lines still pauses where it can be
    closed.

    ``finish_reason`` is why the provider ended the answer: "stop" for a
    finished one, "length" for one cut at a token limit, None when the stream
    ended without saying.
    """

    upstream_model: str | None
    reasoning_text: str
    finish_reason: str | None

    def __iter__(self) -> Iterator[StreamChunk]: ...


class LLMClient:
    """Replaceable LLM interface."""

    model: str

    def generate(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        reasoning: dict[str, object] | None = None,
    ) -> LLMGeneration:
        raise NotImplementedError

    def stream_generate(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        reasoning: dict[str, object] | None = None,
    ) -> TokenStream:
        raise NotImplementedError


_timeout_override: ContextVar[float | None] = ContextVar("llm_timeout_override", default=None)


@contextmanager
def llm_timeout(seconds: float) -> Iterator[None]:
    """Requests made in this context wait up to ``seconds`` instead of the client's timeout."""

    token = _timeout_override.set(seconds)
    try:
        yield
    finally:
        _timeout_override.reset(token)


class OpenAICompatibleLLM(LLMClient):
    """OpenAI-compatible chat completions client."""

    def __init__(
        self,
        api_key: str,
        model: str,
        base_url: str,
        timeout: float = 120.0,
        concurrency_limits: dict[str, int] | None = None,
        stream_usage_urls: Collection[str] = (),
    ) -> None:
        self.api_key = api_key
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        # Base URL -> max requests in flight per API key (a provider's `max_concurrency`).
        self.concurrency_limits = {url.rstrip("/"): n for url, n in (concurrency_limits or {}).items()}
        # Base URLs asked for token counts when streaming (a provider's `stream_usage`).
        self.stream_usage_urls = {url.rstrip("/") for url in stream_usage_urls}

    def _timeout(self) -> float:
        return _timeout_override.get() or self.timeout

    def _api_key_for(self, api_key: str | None, base_url: str) -> str | None:
        # The client's own key belongs to its own URL. A request sent elsewhere
        # without a key of its own goes without one, so the server key can
        # never reach a URL taken from a request.
        if api_key:
            return api_key
        return self.api_key if base_url == self.base_url else None

    def generate(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        reasoning: dict[str, object] | None = None,
    ) -> LLMGeneration:
        resolved_base_url = (base_url or self.base_url).rstrip("/")
        resolved_api_key = self._api_key_for(api_key, resolved_base_url)

        resolved_model = model or self.model
        headers = {
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost:8000",
            "X-Title": "rag-avatar",
        }
        if resolved_api_key:
            headers["Authorization"] = f"Bearer {resolved_api_key}"
        payload = _chat_payload(
            model=resolved_model,
            messages=messages,
            reasoning=reasoning,
        )
        started = time.perf_counter()
        response = None
        usage: object = None
        try:
            limit = self.concurrency_limits.get(resolved_base_url)
            # Waiting for a slot gets the same budget as the request itself.
            with _limiter.slot(resolved_base_url, resolved_api_key, limit, self._timeout()):
                response = httpx.post(
                    f"{resolved_base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                    timeout=self._timeout(),
                )
            response.raise_for_status()
            data = response.json()
            # Read first: an answer that cannot be used below was still paid for.
            usage = _usage_with_header_cost(data.get("usage"), response.headers)
            message = data["choices"][0]["message"]
            answer = message["content"].strip()
            reasoning_text = _reasoning_text(message).strip()
            upstream_model = str(data.get("model") or resolved_model)
            _emit_upstream(
                started, messages, answer, resolved_model, upstream_model, resolved_base_url,
                streaming=False, status="ok", upstream_http_status=response.status_code,
                finish_reason=data["choices"][0].get("finish_reason"), usage=usage,
                reasoning=reasoning_text,
            )
            return LLMGeneration(answer=answer, model=upstream_model, reasoning=reasoning_text)
        except Exception as exc:
            status = response.status_code if response is not None else None
            _emit_upstream(
                started, messages, "", resolved_model, None, resolved_base_url,
                streaming=False, status="error", upstream_http_status=status,
                event_error_code=error_code(exc, status), usage=usage,
            )
            if isinstance(exc, httpx.HTTPStatusError) and response is not None:
                message = _extract_error_message(response)
                raise RuntimeError(_format_http_error(response, message)) from exc
            raise

    def stream_generate(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
        reasoning: dict[str, object] | None = None,
    ) -> TokenStream:
        resolved_base_url = (base_url or self.base_url).rstrip("/")
        return _OpenAICompatibleStream(
            api_key=self._api_key_for(api_key, resolved_base_url),
            model=model or self.model,
            base_url=resolved_base_url,
            messages=messages,
            timeout=self._timeout(),
            analytics_context=current_context(),
            reasoning=reasoning,
            concurrency_limit=self.concurrency_limits.get(resolved_base_url),
            include_usage=resolved_base_url in self.stream_usage_urls,
        )


def validate_api_key(api_key: str, base_url: str, timeout: float = 20.0) -> None:
    resolved_api_key = api_key.strip()
    if not resolved_api_key:
        raise RuntimeError("API key is empty.")

    resolved_base_url = base_url.rstrip("/")
    # The upstream body is not passed on: for a user-supplied URL it would show
    # the user whatever that server answers.
    try:
        response = httpx.get(
            f"{resolved_base_url}/models",
            headers={
                "Authorization": f"Bearer {resolved_api_key}",
                "Content-Type": "application/json",
                "HTTP-Referer": "http://localhost:8000",
                "X-Title": "rag-avatar",
            },
            timeout=timeout,
        )
    except httpx.HTTPError as exc:
        raise RuntimeError("The API URL could not be reached.") from exc
    if response.status_code in (401, 403):
        raise RuntimeError(f"The API key was rejected ({response.status_code}).")
    if response.is_error:
        raise RuntimeError(f"The API key could not be checked ({response.status_code}).")


def check_public_base_url(base_url: str) -> None:
    """Refuse a user-supplied API URL that points into the server's own network.

    The server calls this URL itself, so without the check anyone could make it
    reach localhost, the internal network or a cloud metadata service. Every
    address the host name resolves to must be public.

    httpx resolves the name again when it connects, and a DNS server can answer
    differently the second time (DNS rebinding). Such a connection can still reach
    an internal address, but https stops it there: an internal host cannot present
    a valid certificate for the URL's name, so no request is sent and nothing is
    read. What remains is probing which internal ports are open. Non-ASCII names
    are refused because the stdlib and httpx convert them differently, which
    would let the check look up a different name than the one httpx connects to.
    """

    parsed = urlparse(base_url)
    try:
        port = parsed.port or 443
    except ValueError:
        port = None
    if parsed.scheme != "https" or not parsed.hostname or port is None:
        raise ValueError("A custom API URL must be an https URL.")
    if not parsed.hostname.isascii():
        raise ValueError("A custom API URL's host must be ASCII (use the xn-- form).")
    try:
        infos = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as exc:
        raise ValueError("The API URL's host was not found.") from exc
    for info in infos:
        address = ipaddress.ip_address(str(info[4][0]).split("%")[0])
        if address.version == 6 and address.ipv4_mapped:
            address = address.ipv4_mapped
        if not address.is_global or address.is_multicast:
            raise ValueError("The API URL must point to a public address.")


class _OpenAICompatibleStream:
    def __init__(
        self,
        api_key: str,
        model: str,
        base_url: str,
        messages: list[dict[str, str]],
        timeout: float,
        analytics_context=None,
        reasoning: dict[str, object] | None = None,
        concurrency_limit: int | None = None,
        include_usage: bool = False,
    ) -> None:
        self.api_key = api_key
        self.include_usage = include_usage
        self.concurrency_limit = concurrency_limit
        self.model = model
        self.base_url = base_url
        self.messages = messages
        self.timeout = timeout
        self.upstream_model: str | None = None
        self.analytics_context = analytics_context
        self.reasoning = reasoning
        # Reasoning deltas arrive interleaved with content and are yielded under
        # their own kind, so a caller can show the trace as it is written while
        # keeping it out of the answer. Also joined here for the caller that
        # wants the finished trace in one piece.
        self.reasoning_text: str = ""
        self.finish_reason: str | None = None

    def __iter__(self) -> Iterator[StreamChunk]:
        started = time.perf_counter()
        answer_parts: list[str] = []
        reasoning_parts: list[str] = []
        usage: object = None
        payload = _chat_payload(
            model=self.model,
            messages=self.messages,
            stream=True,
            reasoning=self.reasoning,
            include_usage=self.include_usage,
        )
        headers = {
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost:8000",
            "X-Title": "rag-avatar",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        response = None
        try:
            # The slot is held for the whole stream: the provider counts the
            # request as open until its last token.
            with _limiter.slot(self.base_url, self.api_key, self.concurrency_limit, self.timeout), \
                    httpx.Client(timeout=self.timeout) as client:
                with client.stream(
                "POST",
                f"{self.base_url}/chat/completions",
                headers=headers,
                json=payload,
                ) as response:
                    _raise_for_status_with_body(response)
                    for line in response.iter_lines():
                        if not line:
                            continue
                        if not line.startswith("data:"):
                            yield (IDLE, "")
                            continue
                        data = line.removeprefix("data:").strip()
                        if data == "[DONE]":
                            break
                        try:
                            event = json.loads(data)
                        except ValueError:
                            yield (IDLE, "")
                            continue
                        event_model = event.get("model")
                        if isinstance(event_model, str) and event_model.strip():
                            self.upstream_model = event_model.strip()
                        # Sent once near the end, with or without choices in the same chunk.
                        usage = event.get("usage") or usage
                        choices = event.get("choices") or []
                        if not choices:
                            yield (IDLE, "")
                            continue
                        if choices[0].get("finish_reason"):
                            self.finish_reason = str(choices[0]["finish_reason"])
                        delta = choices[0].get("delta") or {}
                        reasoning_delta = _reasoning_text(delta)
                        if reasoning_delta:
                            reasoning_parts.append(reasoning_delta)
                            self.reasoning_text = "".join(reasoning_parts)
                            yield (REASONING, reasoning_delta)
                        content = delta.get("content")
                        if content:
                            text = str(content)
                            answer_parts.append(text)
                            yield (ANSWER, text)
                        elif not reasoning_delta:
                            yield (IDLE, "")
            context_manager = bind_context(self.analytics_context) if self.analytics_context else nullcontext()
            with context_manager:
                _emit_upstream(
                    started, self.messages, "".join(answer_parts), self.model,
                    self.upstream_model or self.model, self.base_url, streaming=True,
                    status="ok", upstream_http_status=response.status_code if response else None,
                    finish_reason=self.finish_reason, usage=usage, reasoning=self.reasoning_text,
                )
        except GeneratorExit:
            context_manager = bind_context(self.analytics_context) if self.analytics_context else nullcontext()
            with context_manager:
                _emit_upstream(
                    started, self.messages, "".join(answer_parts), self.model, self.upstream_model,
                    self.base_url, streaming=True, status="cancelled",
                    upstream_http_status=response.status_code if response else None,
                    event_error_code="client_cancelled", usage=usage, reasoning=self.reasoning_text,
                )
            raise
        except Exception as exc:
            status = response.status_code if response is not None else None
            context_manager = bind_context(self.analytics_context) if self.analytics_context else nullcontext()
            with context_manager:
                _emit_upstream(
                    started, self.messages, "".join(answer_parts), self.model, self.upstream_model,
                    self.base_url, streaming=True, status="error", upstream_http_status=status,
                    event_error_code=error_code(exc, status), usage=usage, reasoning=self.reasoning_text,
                )
            if isinstance(exc, httpx.HTTPStatusError) and response is not None:
                message = _extract_error_message(response)
                raise RuntimeError(_format_http_error(response, message)) from exc
            raise


def _emit_upstream(
    started: float,
    messages: list[dict[str, str]],
    answer: str,
    requested_model: str,
    upstream_model: str | None,
    base_url: str,
    *,
    streaming: bool,
    status: str,
    upstream_http_status: int | None,
    event_error_code: str | None = None,
    finish_reason: str | None = None,
    usage: object = None,
    reasoning: str = "",
) -> None:
    context = current_context()
    input_text = "\n".join(str(message.get("content") or "") for message in messages)
    emit(
        "upstream_call",
        status=status,
        duration_ms=ms(time.perf_counter() - started),
        purpose=context.purpose if context else "other",
        provider=context.provider if context else None,
        requested_model=requested_model,
        upstream_model=upstream_model,
        endpoint_host=endpoint_host(base_url),
        key_source=context.key_source if context else ("server" if base_url else "none"),
        streaming=streaming,
        upstream_http_status=upstream_http_status,
        input_chars=len(input_text),
        input_tokens_estimated=estimated_tokens(input_text),
        output_chars=len(answer),
        # With the reasoning the provider let us see, as in its own output count.
        output_tokens_estimated=estimated_tokens(answer) + estimated_tokens(reasoning),
        reasoning_tokens_estimated=estimated_tokens(reasoning),
        **_usage_fields(usage),
        finish_reason=finish_reason,
        error_code=event_error_code,
    )


def _raise_for_status_with_body(response: httpx.Response) -> None:
    """`raise_for_status`, but keep the error body readable.

    A streaming response only holds its body while `client.stream(...)` is open.
    Raising here and reading later got us the opposite of an error message: the
    body was gone, so `_extract_error_message` reported httpx complaining about
    an unread stream instead of the "rate limit exceeded" the provider sent.
    Read it while we still can — it is an error payload, so it is small.
    """
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError:
        try:
            response.read()
        except Exception:  # A body we cannot read must not mask the status.
            pass
        raise


def _extract_error_message(response: httpx.Response) -> str:
    try:
        response.read()
    except Exception:
        # Already read, or no longer readable. Either way the decoding below
        # says what is actually available.
        pass

    try:
        payload = response.json()
    except (ValueError, json.JSONDecodeError, httpx.ResponseNotRead, httpx.StreamError):
        try:
            return response.text[:500] or "No response body."
        except (httpx.ResponseNotRead, httpx.StreamError):
            return "No response body."

    if not isinstance(payload, dict):
        # Not every gateway answers an error with an object.
        return str(payload)[:500]

    error = payload.get("error")
    if isinstance(error, dict):
        return str(error.get("message") or error)
    if error:
        return str(error)
    return str(payload)[:500]


def _chat_payload(
    *,
    model: str,
    messages: list[dict[str, str]],
    stream: bool = False,
    reasoning: dict[str, object] | None = None,
    include_usage: bool = False,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "model": model,
        "messages": messages,
    }
    if stream:
        payload["stream"] = True
        if include_usage:
            payload["stream_options"] = {"include_usage": True}
    if _supports_custom_temperature(model):
        payload["temperature"] = 0.2
    # Only ever what the model's declared metadata produced; strict servers 400
    # on unknown fields, so nothing is sent speculatively.
    if reasoning:
        payload.update(reasoning)
    return payload


def _supports_custom_temperature(model: str) -> bool:
    normalized = model.lower().removeprefix("openai/").removeprefix("azure/")
    return not (
        normalized.startswith("gpt-5")
        or normalized.startswith("o1")
        or normalized.startswith("o3")
        or normalized.startswith("o4")
    )


def _format_http_error(response: httpx.Response, message: str) -> str:
    retry_after = response.headers.get("retry-after")
    details = f"LLM request failed ({response.status_code}): {message}"
    if response.status_code == 429:
        # The provider's own text goes to the log, not the user: it is English
        # gateway detail (limit types, a hash of our API key) nobody can act on.
        # Retry-After is not passed on either: e-infra sends 18000 s for a
        # parallel-request limit that frees up in seconds.
        logger.warning("%s (retry-after: %s)", details, retry_after)
        return f"{BUSY_MESSAGE} {RETRY_LATER} (HTTP 429)"
    return details
