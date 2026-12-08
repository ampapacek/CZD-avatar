"""What the browser is told when a turn fails unexpectedly.

Raw exception text can carry upstream URLs, provider response bodies, file
paths or key hashes, so the browser gets a short Czech message and a code; the
full error is logged under the same code.
"""

from __future__ import annotations

import logging
import uuid

import httpx

from app.llm.client import BUSY_MESSAGE, LLMBusyError

logger = logging.getLogger(__name__)

TIMEOUT_MESSAGE = "Služba neodpověděla včas, zkus to prosím znovu."
# Used for network errors of any upstream (search, LLM), so it names neither.
UPSTREAM_UNAVAILABLE_MESSAGE = "Spojení s externí službou se nepovedlo, zkus to prosím znovu."

_LLM_ERROR_PREFIX = "LLM request failed ("


def public_error(exc: BaseException, *, context: str = "Request") -> str:
    """The message safe to show for ``exc``; logs the full error with a code."""

    if isinstance(exc, LLMBusyError):
        return str(exc)
    text = str(exc)
    if isinstance(exc, RuntimeError):
        if text.startswith(BUSY_MESSAGE):
            return text
        if text.startswith(_LLM_ERROR_PREFIX):
            # The provider's reason (bad model, context too long...) is shown on
            # purpose; tests/test_llm_errors.py pins it.
            return text
    if isinstance(exc, httpx.TimeoutException):
        logger.error("%s timed out: %r", context, exc)
        return TIMEOUT_MESSAGE
    if isinstance(exc, httpx.HTTPError):
        logger.error("%s failed: %r", context, exc)
        return UPSTREAM_UNAVAILABLE_MESSAGE
    code = uuid.uuid4().hex[:8]
    logger.error("%s failed (code %s): %r", context, code, exc, exc_info=exc)
    return f"Interní chyba, zkus to prosím znovu. (kód {code})"
