"""Pages, icons and the health check."""

from __future__ import annotations

import functools
import hashlib
import logging
import re
from html import escape
from pathlib import Path

from fastapi import APIRouter, Response
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

from app.api import deps
from app.auth import current_user, is_admin_user
from app.instance import instance_config
from app.models import HealthResponse

logger = logging.getLogger(__name__)

router = APIRouter()


static_dir = Path(__file__).parent.parent / "static"
ufal_logo_path = static_dir / "logo_ufal_110u.png"

_VERSIONED_ASSET_RE = re.compile(r"(static/([\w./-]+))\?v=[^\"']*")


def _asset_version(path: Path) -> str:
    """Short content hash of a static file, cached until the file changes."""

    stat = path.stat()
    return _hash_file(path, stat.st_mtime_ns, stat.st_size)


@functools.lru_cache(maxsize=64)
def _hash_file(path: Path, mtime_ns: int, size: int) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def _render_page(name: str = "index.html") -> str:
    """A static page with every `static/<file>?v=...` pointed at that file's content hash.

    The hash changes exactly when the file does, so a deploy never has to bump a
    version by hand and a browser never keeps running last week's bundle.
    """

    def versioned(match: re.Match[str]) -> str:
        asset = static_dir / match.group(2)
        try:
            return f"{match.group(1)}?v={_asset_version(asset)}"
        except OSError:
            return match.group(0)

    html = (static_dir / name).read_text(encoding="utf-8")
    html = html.replace("{{APP_TITLE}}", escape(instance_config().app_title))
    return _VERSIONED_ASSET_RE.sub(versioned, html)


@router.get("/", include_in_schema=False)
def index() -> HTMLResponse:
    # no-cache: the browser may store the page but must revalidate it on every
    # load. A heuristically cached index.html pinned old asset versions and
    # served a stale UI long after a deploy.
    return HTMLResponse(_render_page(), headers={"Cache-Control": "no-cache"})


@router.get("/login", include_in_schema=False)
def login_page() -> Response:
    # AuthMiddleware sends logged-out visitors of "/" here; anyone else belongs in the app.
    if not deps.settings.auth_enabled or current_user.get() is not None:
        return RedirectResponse("./", status_code=303)
    return HTMLResponse(_render_page("login.html"), headers={"Cache-Control": "no-cache"})


@router.get("/admin", include_in_schema=False)
def admin_page() -> Response:
    # AuthMiddleware sends logged-out visitors to the login page.
    if not deps.settings.auth_enabled or not is_admin_user():
        return RedirectResponse("./", status_code=303)
    return HTMLResponse(_render_page("admin.html"), headers={"Cache-Control": "no-cache"})


@router.get("/logo_ufal_110u.png", include_in_schema=False)
def ufal_logo() -> FileResponse:
    return FileResponse(ufal_logo_path)


@router.get("/favicon.ico", include_in_schema=False)
@router.get("/apple-touch-icon.png", include_in_schema=False)
@router.get("/apple-touch-icon-precomposed.png", include_in_schema=False)
def site_icon() -> FileResponse:
    # Browsers and iOS request these legacy root paths regardless of the
    # <link rel="icon"> tag; serve the SVG mark so they stop 404ing.
    return FileResponse(static_dir / "favicon.svg", media_type="image/svg+xml")


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok")
