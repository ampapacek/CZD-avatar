"""Login gate, daily request limit, the current user and shared-item ownership.

Everything here is inert unless AUTH_ENABLED is set: the middleware passes
requests straight through. The account endpoints are in `app.api.accounts`;
they report that accounts are off.
"""

from __future__ import annotations

from contextvars import ContextVar

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse, RedirectResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.accounts import (
    account_owner_id,
    AccountStore,
    HistoryLimits,
    User,
)
from app.config import get_settings

settings = get_settings()

# The logged-in user of the request being handled, set by AuthMiddleware.
# Starlette copies the context into the worker thread of a sync endpoint.
current_user: ContextVar[User | None] = ContextVar("current_user", default=None)

# Reachable without logging in. /settings stays public because the deploy
# health check polls it; it carries no secrets.
PUBLIC_PATHS = {
    "/health",
    "/settings",
    "/login",
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/apple-touch-icon-precomposed.png",
    "/logo_ufal_110u.png",
}
PUBLIC_PREFIXES = ("/static/", "/auth/")
# The endpoints that cost an LLM or mSearch call, one per user action.
# /chat and /chat/stream count themselves (count_request below), because an
# answer from the answer cache costs nothing and is not counted.
COUNTED_PATHS = {"/retrieve", "/retrieve/stream", "/query-transform"}
QUOTA_HEADER = "X-Daily-Requests-Remaining"

_store: AccountStore | None = None


def get_store() -> AccountStore:
    global _store
    if _store is None:
        _store = AccountStore(
            settings.auth_db_path,
            default_registration_mode=settings.auth_registration_mode,
        )
    return _store


def set_store(store: AccountStore | None) -> None:
    """Point the app at another database (tests)."""

    global _store
    _store = store


def is_admin_user() -> bool:
    user = current_user.get()
    return user is not None and user.is_admin


def _app_path(scope: Scope) -> str:
    path = scope.get("path") or "/"
    root_path = scope.get("root_path") or ""
    if root_path and path.startswith(root_path):
        path = path[len(root_path):] or "/"
    return path


def _is_public(path: str) -> bool:
    return path in PUBLIC_PATHS or path.startswith(PUBLIC_PREFIXES)


def _quota_exceeded_detail(limit: int) -> str:
    return (
        f"Dnešní limit {limit} dotazů je vyčerpaný. Limit se obnoví o půlnoci; "
        "pokud potřebuješ víc, napiš administrátorovi."
    )


class AuthMiddleware:
    """Resolve the session cookie, guard non-public paths and count requests."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not settings.auth_enabled:
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        store = get_store()
        user = await run_in_threadpool(store.session_user, request.cookies.get(settings.auth_cookie_name))
        path = _app_path(scope)
        if user is None and not _is_public(path):
            if path == "/" and request.method in ("GET", "HEAD"):
                # Relative, so it also works when the app is served under a prefix.
                # The query (e.g. ?shared=<id>) rides along for after the login.
                query = scope.get("query_string", b"").decode("latin-1")
                response = RedirectResponse(f"login?{query}" if query else "login", status_code=303)
            else:
                response = JSONResponse({"detail": "Přihlas se prosím."}, status_code=401)
            await response(scope, receive, send)
            return

        if user is not None and path in COUNTED_PATHS and request.method == "POST":
            limit = settings.user_daily_request_limit
            remaining = await run_in_threadpool(store.consume_request, user, limit)
            if remaining is None:
                response = JSONResponse(
                    {"detail": _quota_exceeded_detail(limit)},
                    status_code=429,
                    headers={QUOTA_HEADER: "0"},
                )
                await response(scope, receive, send)
                return
            send = _with_header(send, QUOTA_HEADER, str(remaining))

        token = current_user.set(user)
        try:
            await self.app(scope, receive, send)
        finally:
            current_user.reset(token)


def count_request() -> dict[str, str]:
    """Count one request of the logged-in user, for an endpoint that counts
    itself. Returns the quota header to send; raises 429 over the limit."""

    user = current_user.get()
    if not settings.auth_enabled or user is None:
        return {}
    limit = settings.user_daily_request_limit
    remaining = get_store().consume_request(user, limit)
    if remaining is None:
        raise HTTPException(status_code=429, detail=_quota_exceeded_detail(limit), headers={QUOTA_HEADER: "0"})
    return {QUOTA_HEADER: str(remaining)}


def _with_header(send: Send, name: str, value: str) -> Send:
    async def wrapped(message: Message) -> None:
        if message["type"] == "http.response.start":
            MutableHeaders(scope=message).append(name, value)
        await send(message)

    return wrapped


def account_payload(user: User | None) -> dict[str, object]:
    """What the browser needs to know about accounts and the current user."""

    if not settings.auth_enabled:
        return {"enabled": False}
    store = get_store()
    limit = settings.user_daily_request_limit
    payload: dict[str, object] = {
        "enabled": True,
        "registration_mode": store.registration_mode(),
        "daily_limit": limit,
        "user": None,
    }
    if user is not None:
        used = store.requests_today(user.id)
        # history_mode / author_name are None until the user chooses.
        payload["user"] = {"email": user.email, "is_admin": user.is_admin, **store.prefs(user.id)}
        payload["requests_today"] = used
        # None means unlimited.
        payload["requests_remaining"] = None if user.is_admin or limit <= 0 else max(limit - used, 0)
    return payload


def history_limits() -> HistoryLimits:
    return HistoryLimits(
        max_entries=settings.user_history_max_entries,
        max_bytes=int(settings.user_history_max_mb * 1024 * 1024),
    )


def history_storage_off() -> bool:
    """True when the logged-in user chose not to store history ("neukládat"):
    their answers then do not go into the shared answer cache either."""

    user = current_user.get()
    return settings.auth_enabled and user is not None and get_store().history_mode(user.id) == "none"


# Shared-item ownership ------------------------------------------------------
# Without accounts a shared item belongs to the random id of the browser that
# made it. With accounts, new items belong to the account ("user:<id>"), and
# the browser ids a user sends are linked to their account on first use, so
# what they shared before logging in (or from another browser) stays theirs.


def requester_owner_ids(owner_id: str | None) -> frozenset[str]:
    """The owner ids the requester may act as."""

    requester = (owner_id or "").strip()
    user = current_user.get()
    if not settings.auth_enabled or user is None:
        return frozenset({requester}) if requester else frozenset()
    store = get_store()
    if requester:
        store.link_owner_id(user.id, requester)
    return frozenset(store.owner_ids(user.id))


def new_owner_id(owner_id: str | None) -> str:
    """The owner id a newly shared item is stored with."""

    user = current_user.get()
    if settings.auth_enabled and user is not None:
        # Links the browser id too, as a read would.
        requester_owner_ids(owner_id)
        return account_owner_id(user.id)
    return (owner_id or "").strip()
