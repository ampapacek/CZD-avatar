"""The FastAPI app: routers, middleware, startup and shutdown.

The routes live in `app.api`; what they share is in `app.api.deps`.
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import time
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.staticfiles import StaticFiles

from app.analytics import configure as configure_analytics
from app.api import (
    accounts,
    admin_stats,
    answer_cache,
    chat,
    deps,
    pages,
    placeholders,
    prompt_presets,
    query_transform,
    retrieval,
    shared_history,
)
from app.api import settings as settings_api
from app.auth import AuthMiddleware
from app.auth import get_store as get_account_store
from app.llm.providers import warn_missing_api_keys
from app.logging_config import configure_logging

logger = logging.getLogger(__name__)


class _QuietWarmPolls(logging.Filter):
    """Drop the access-log line for each poll of the warming status (every 2 s
    while the Cache dialog shows a run); its failures are still logged."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        return not (
            isinstance(args, tuple) and len(args) == 5
            and args[1] == "GET" and str(args[2]).endswith("/answer-cache/warm") and args[4] == 200
        )


logging.getLogger("uvicorn.access").addFilter(_QuietWarmPolls())


async def _run_discovery(phase: str, jobs) -> None:
    for label, work in jobs:
        started = time.perf_counter()
        try:
            await asyncio.to_thread(work)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("%s %s failed; keeping the previous result", phase, label)
        else:
            logger.info("%s %s finished in %.2fs", phase, label, time.perf_counter() - started)


async def _prewarm_discovery() -> None:
    """Fill the discovery caches at startup instead of on the first request.

    `/settings` needs the provider catalogues and the live mSearch collection
    list, and both were fetched by whichever request asked for them first —
    measured at roughly 4.8s and 0.6s on a cold worker, which is exactly the
    delay before the WP, prompt and collection controls can be populated.
    Warming them here means the browser's first `/settings` usually finds them
    ready.

    This does not make `/settings` non-blocking: a request that arrives before
    the prewarm finishes still waits, now on the same work already in flight.
    Failures are logged and left to the request path to retry.
    """

    await _run_discovery(
        "Startup",
        (
            ("provider discovery", deps.refresh_provider_state),
            ("collection discovery", deps.pipeline.retrievers.list_collections),
        ),
    )


async def _discovery_loop(interval_seconds: float) -> None:
    """Startup discovery, then a forced re-fetch every `interval_seconds`.

    Keeping the caches fresh here means a request never has to fetch: their
    TTLs (`LLM_MODELS_CACHE_TTL_SECONDS`, a retriever's `collections_cache_ttl_seconds`)
    are set longer than the interval, so they only expire if this refresh has
    been failing for a while. Each uvicorn worker runs its own loop.
    """

    await _prewarm_discovery()
    if interval_seconds <= 0:
        return
    while True:
        await asyncio.sleep(interval_seconds)
        await _run_discovery(
            "Scheduled",
            (
                ("provider discovery", deps.refresh_provider_state_in_background),
                (
                    "collection discovery",
                    functools.partial(deps.pipeline.retrievers.list_collections, force_refresh=True),
                ),
            ),
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    log_path = configure_logging("api")
    logger.info("Starting API; log file: %s", log_path)
    deps.analytics = configure_analytics(
        deps.settings.analytics_enabled,
        deps.settings.analytics_dir,
        deps.settings.analytics_instance_id,
    )
    warn_missing_api_keys()
    if deps.settings.auth_enabled:
        # Create the database now, so a bad AUTH_DB_PATH fails the start, not the first login.
        logger.info("User accounts enabled; database: %s", get_account_store().path)
    discovery = asyncio.create_task(_discovery_loop(deps.settings.discovery_refresh_interval_seconds))
    yield
    logger.info("Shutting down API")
    discovery.cancel()
    with suppress(asyncio.CancelledError):
        await discovery
    deps.pipeline.close()


app = FastAPI(title="rag-avatar", version="0.1.0", lifespan=lifespan)
app.add_middleware(AuthMiddleware)
app.include_router(accounts.router)
app.mount("/static", StaticFiles(directory=pages.static_dir), name="static")
for module in (
    pages,
    settings_api,
    prompt_presets,
    query_transform,
    shared_history,
    placeholders,
    retrieval,
    chat,
    answer_cache,
    admin_stats,
):
    app.include_router(module.router)


@app.exception_handler(RequestValidationError)
async def _validation_error(request: Request, exc: RequestValidationError) -> Response:
    """FastAPI's 422, but with ASCII escapes: the default echoes the input, and
    a lone surrogate from JSON cannot be encoded as UTF-8, so the 422 became a 500."""

    body = json.dumps({"detail": jsonable_encoder(exc.errors())}, ensure_ascii=True)
    return Response(body, status_code=422, media_type="application/json")

