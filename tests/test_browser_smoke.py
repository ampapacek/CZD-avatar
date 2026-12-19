"""Browser smoke test: click through the main paths of the page in Chromium.

Most of the page script has no unit tests, so this is the check that a change
to it did not break a button. The app runs in this process on a free port,
with the fake LLM and the fake retrievers from tests/, in a scratch folder so
nothing is written into the checkout. Any error in the browser console fails
the test.

Needs a Playwright browser: `uv run playwright install --only-shell chromium`. Without one
the tests are skipped, unless REQUIRE_BROWSER_TESTS is set (CI sets it).
"""

from __future__ import annotations

import os
import re
import socket
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import patch

import pytest

playwright_api = pytest.importorskip("playwright.sync_api")
expect = playwright_api.expect

import uvicorn  # noqa: E402

from app import auth, main  # noqa: E402
from app.accounts import AccountStore  # noqa: E402
from app.api import deps  # noqa: E402
from app.retrieval.base import Snippet  # noqa: E402
from tests.fake_llm import FakeLLM, fake_llm  # noqa: E402

ANSWER = "Karel IV. byl český král a římský císař [^Z1]."
SNIPPETS = [
    Snippet(
        id="karel-1",
        text="Karel IV. založil v roce 1348 v Praze univerzitu.",
        metadata={"title": "Karel IV.", "url": "https://example.test/karel"},
        score=0.9,
    ),
    Snippet(
        id="karel-2",
        text="Karel IV. byl korunován římským císařem v roce 1355.",
        metadata={"title": "Lucemburkové", "url": "https://example.test/lucemburkove"},
        score=0.7,
    ),
]
ADMIN_EMAIL = "admin@example.test"
ADMIN_PASSWORD = "admin password"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="module")
def scratch(tmp_path_factory) -> Iterator[Path]:
    """Run in a scratch folder: the stores' default paths (data/...) are relative."""

    folder = tmp_path_factory.mktemp("browser")
    previous = Path.cwd()
    os.chdir(folder)
    yield folder
    os.chdir(previous)


@pytest.fixture(scope="module")
def base_url(scratch: Path) -> Iterator[str]:
    port = _free_port()
    config = uvicorn.Config(main.app, host="127.0.0.1", port=port, lifespan="off", ws="none", log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        if time.monotonic() > deadline or not thread.is_alive():
            raise RuntimeError("The app did not start")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join(timeout=10)


@pytest.fixture(scope="module")
def browser() -> Iterator[object]:
    with playwright_api.sync_playwright() as playwright:
        try:
            browser = playwright.chromium.launch()
        except playwright_api.Error as exc:
            if os.environ.get("REQUIRE_BROWSER_TESTS"):
                raise
            pytest.skip(f"No Playwright browser ({exc.message.splitlines()[0]}); run `uv run playwright install --only-shell chromium`")
        yield browser
        browser.close()


@pytest.fixture
def llm() -> Iterator[FakeLLM]:
    with fake_llm(FakeLLM(ANSWER, utility_answer="Karel IV. císař")) as llm:
        yield llm


@pytest.fixture(autouse=True)
def _snippets() -> None:
    for retriever_id in ("msearch", "local"):
        deps.pipeline.retrievers.get(retriever_id).snippets = list(SNIPPETS)


@pytest.fixture
def page(browser, base_url: str, llm: FakeLLM) -> Iterator[object]:
    """A fresh browser profile on the app's page; fails on any console error."""

    context = browser.new_context(base_url=base_url, locale="cs-CZ")
    page = context.new_page()
    errors: list[str] = []
    page.on("console", lambda message: errors.append(f"console: {message.text}") if message.type == "error" else None)
    page.on("pageerror", lambda error: errors.append(f"page error: {error}"))
    page.set_default_timeout(10_000)
    yield page
    context.close()
    assert not errors, "\n".join(errors)


def open_page(page) -> None:
    page.goto("/")
    expect(page.locator("#wpSelect option")).not_to_have_count(0)


def ask(page, question: str) -> None:
    page.fill("#question", question)
    page.click("#submitButton")
    expect(page.locator("#answer")).to_contain_text("český král")
    expect(page.locator("#submitButton")).to_be_enabled()


def close_dialog(page, dialog: str, close_button: str) -> None:
    page.click(close_button)
    expect(page.locator(dialog)).not_to_be_visible()


def test_ask_streams_an_answer_with_sources(page, llm: FakeLLM) -> None:
    open_page(page)
    ask(page, "Kdo byl Karel IV.?")

    expect(page.locator("#sources")).to_contain_text("založil v roce 1348")
    # The answer cites only the first source; the other one is folded away.
    expect(page.locator("#sources")).to_contain_text("necitované zdroje (1)")
    expect(page.locator("#answerActions")).to_be_visible()
    assert len(llm.answer_calls) == 1
    assert "Kdo byl Karel IV.?" in llm.answer_calls[0]["messages"][-1]["content"]


def test_retrieve_sources_only(page, llm: FakeLLM) -> None:
    open_page(page)
    page.fill("#question", "Kdo byl Karel IV.?")
    page.click("#retrieveButton")

    expect(page.locator("#sources")).to_contain_text("založil v roce 1348")
    assert llm.answer_calls == []


def test_history_list_and_detail(page) -> None:
    open_page(page)
    ask(page, "Kdo byl Karel IV.?")

    page.click("#historyButton")
    expect(page.locator("#historyDialog")).to_be_visible()
    item = page.locator("#historyList .history-item").first
    expect(item).to_contain_text("Kdo byl Karel IV.?")
    item.click()
    expect(page.locator("#historyDetail")).to_contain_text("český král")
    close_dialog(page, "#historyDialog", "#closeHistoryButton")


def test_conversation_turn(page, llm: FakeLLM) -> None:
    open_page(page)
    page.click("#modeConversationButton")
    expect(page.locator("#conversationView")).to_be_visible()
    page.fill("#conversationQuestion", "Kdo byl Karel IV.?")
    page.click("#conversationSubmitButton")
    messages = page.locator("#conversationMessages .conversation-message")
    expect(messages).to_have_count(2)
    expect(messages.last).to_contain_text("český král")
    expect(page.locator("#conversationList")).to_contain_text("Karel IV.")

    page.fill("#conversationQuestion", "A kdy zemřel?")
    page.click("#conversationSubmitButton")
    expect(messages).to_have_count(4)
    expect(page.locator("#conversationSubmitButton")).to_be_enabled()
    assert len(llm.answer_calls) == 2


def test_settings_switch_prompt_and_model(page, llm: FakeLLM) -> None:
    open_page(page)
    page.click("#settingsButton")
    expect(page.locator("#settingsDialog")).to_be_visible()
    page.select_option("#promptPreset", "wp1-historik")
    expect(page.locator("#systemPrompt")).to_have_value(re.compile("testovací historik"))
    page.click("#settingsModelsTab")
    expect(page.locator("#contextWindowTokens")).to_be_visible()
    close_dialog(page, "#settingsDialog", "#closeSettingsButton")

    page.click(".response-settings summary")
    page.select_option("#activePromptPreset", "wp1-laik")
    page.click(".model-settings summary")
    page.select_option("#model", "test-model-large")
    ask(page, "Kdo byl Karel IV.?")
    call = llm.answer_calls[-1]
    assert "průvodce pro laiky" in call["messages"][0]["content"]
    assert call["model"] == "test-model-large"


def test_storage_dialog(page) -> None:
    open_page(page)
    ask(page, "Kdo byl Karel IV.?")
    page.click("#historyButton")
    page.click("#historyStorageButton")
    expect(page.locator("#storageDialog")).to_be_visible()
    expect(page.locator("#storageBreakdown")).not_to_be_empty()
    close_dialog(page, "#storageDialog", "#closeStorageButton")


@pytest.fixture
def accounts(scratch: Path) -> Iterator[None]:
    """User accounts and the answer cache on, with one admin account."""

    store = AccountStore(scratch / "users.sqlite3")
    if not store.authenticate(ADMIN_EMAIL, ADMIN_PASSWORD):
        store.create_user(ADMIN_EMAIL, ADMIN_PASSWORD, is_admin=True)
    auth.set_store(store)
    with (
        patch.object(deps.settings, "auth_enabled", True),
        patch.object(deps.settings, "auth_cookie_secure", False),
        patch.object(deps.settings, "answer_cache_enabled", True),
        patch.object(deps.settings, "answer_cache_path", scratch / "answer_cache.sqlite3"),
    ):
        yield
    auth.set_store(None)


def test_account_and_cache_dialogs(page, accounts) -> None:
    page.goto("/")
    page.fill("input[type=email]", ADMIN_EMAIL)
    page.fill("input[type=password]", ADMIN_PASSWORD)
    page.locator("button[type=submit]").first.click()
    expect(page.locator("#wpSelect option")).not_to_have_count(0)

    page.click("#accountButton")
    expect(page.locator("#accountDialog")).to_be_visible()
    expect(page.locator("#accountDialog")).to_contain_text(ADMIN_EMAIL)
    close_dialog(page, "#accountDialog", "#closeAccountButton")

    ask(page, "Kdo byl Karel IV.?")
    page.click("#cacheButton")
    expect(page.locator("#cacheDialog")).to_be_visible()
    expect(page.locator("#cacheDialog")).to_contain_text("Kdo byl Karel IV.?")
    close_dialog(page, "#cacheDialog", "#closeCacheButton")
