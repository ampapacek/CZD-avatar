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
import uuid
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
from app.llm.client import ANSWER as ANSWER_PART  # noqa: E402
from app.retrieval.base import Snippet  # noqa: E402
from tests.fake_llm import FakeLLM, FakeStream, fake_llm  # noqa: E402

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


def unique_question() -> str:
    """The server's stores outlive a test; a question of its own tells its items apart."""

    return f"Kdo byl Karel IV.? {uuid.uuid4().hex[:8]}"


def accept_next_dialog(page, text: str | None = None) -> None:
    page.once("dialog", lambda dialog: dialog.accept(text) if text is not None else dialog.accept())


def open_section(page, selector: str, title: str) -> None:
    """Unfold the <details> with this title inside ``selector``."""

    page.locator(f"{selector} summary", has_text=title).click()


def test_share_answer_and_open_its_link(page) -> None:
    question = unique_question()
    open_page(page)
    ask(page, question)

    page.click("#shareAnswerButton")
    accept_next_dialog(page, "Tester")
    page.locator("#answerSharePanel button", has_text="Sdílet všem").click()
    link = page.locator("#answerSharePanel .history-link-input")
    expect(link).to_have_value(re.compile(r"\?shared="))
    url = link.input_value()

    page.click("#historyButton")
    expect(page.locator("#historyAuthorNameLabel")).to_have_text("Tester")
    page.click("#historyTabShared")
    expect(page.locator("#historyList .history-item", has_text=question)).to_contain_text("Tester")
    close_dialog(page, "#historyDialog", "#closeHistoryButton")

    page.goto(url)
    expect(page.locator("#historyDialog")).to_be_visible()
    expect(page.locator("#historyDetail h3")).to_have_text(question)
    expect(page.locator("#historyDetail")).to_contain_text("český král")

    page.click("#historyDetail [data-shared-card-toggle]")
    accept_next_dialog(page)
    page.click('#historyDetail [data-share-action="unshare"]')
    expect(page.locator("#historyShareStatus")).to_have_text("Sdílení bylo zrušeno.")
    expect(page.locator("#historyList")).not_to_contain_text(question)


def test_history_filter_restore_and_batch_delete(page) -> None:
    first, second = unique_question(), unique_question()
    open_page(page)
    ask(page, first)
    ask(page, second)
    page.fill("#question", "")

    page.click("#historyButton")
    items = page.locator("#historyList .history-item")
    expect(items).to_have_count(2)
    page.fill("#historyFilterText", first[-8:])
    expect(items).to_have_count(1)
    expect(items).to_contain_text(first)

    page.click("#reuseHistoryButton")
    expect(page.locator("#historyDialog")).not_to_be_visible()
    expect(page.locator("#question")).to_have_value(first)
    expect(page.locator("#answer")).to_contain_text("český král")
    # A stored source keeps its title, not the text of the passage.
    expect(page.locator("#sources .source")).to_contain_text("Karel IV.")

    page.click("#historyButton")
    page.click("#historyBatchToggle")
    expect(page.locator("#historyBatchBar")).to_be_visible()
    page.click("#historySelectShownButton")
    expect(page.locator("#historyBatchCount")).to_have_text("Vybráno 1")
    accept_next_dialog(page)
    page.click("#deleteSelectedButton")
    page.fill("#historyFilterText", "")
    expect(items).to_have_count(1)
    expect(items).to_contain_text(second)
    page.click("#historyBatchToggle")
    expect(page.locator("#historyBatchBar")).to_be_hidden()


def test_continue_answer_in_conversation_and_delete_it(page, llm: FakeLLM) -> None:
    open_page(page)
    ask(page, "Kdo byl Karel IV.?")
    page.click("#continueInConversationButton")
    expect(page.locator("#conversationView")).to_be_visible()
    messages = page.locator("#conversationMessages .conversation-message")
    expect(messages).to_have_count(2)

    page.fill("#conversationQuestion", "A kdy zemřel?")
    page.click("#conversationSubmitButton")
    expect(messages).to_have_count(4)
    expect(page.locator("#conversationSubmitButton")).to_be_enabled()

    accept_next_dialog(page)
    page.click("#conversationList [data-delete-conversation-id]")
    # Deleting the last conversation opens an empty one in its place.
    expect(messages).to_have_count(0)
    expect(page.locator("#conversationList")).not_to_contain_text("Karel IV.")
    page.click("#modeSingleButton")
    expect(page.locator("#question")).to_be_visible()


def test_citation_and_source_card_highlight_each_other(page) -> None:
    open_page(page)
    ask(page, "Kdo byl Karel IV.?")
    marker = page.locator("#answer .footnote-ref a").first
    card = page.locator("#sources .source.cited-source")

    marker.click()
    expect(card).to_have_class(re.compile("source-pulse"))

    card.click(position={"x": 4, "y": 4})
    expect(card).to_have_class(re.compile("active-source"))
    expect(marker).to_have_class(re.compile("citation-active"))
    card.click(position={"x": 4, "y": 4})
    expect(marker).not_to_have_class(re.compile("citation-active"))


def test_global_placeholder_editor_and_control(page, llm: FakeLLM) -> None:
    open_page(page)
    page.click("#settingsButton")
    open_section(page, "#settingsDialog", "Globální proměnné promptu")
    page.click("#newGlobalPlaceholderButton")
    page.fill("#placeholderDefName", "tone")
    page.fill("#placeholderDefLabel", "Tón odpovědi")
    page.click('#placeholderDefActions [data-def-action="save"]')
    row = page.locator('#globalPlaceholderDefsList [data-global-placeholder="tone"]')
    expect(row).to_contain_text("Tón odpovědi")

    row.locator("[data-edit-global]").click()
    page.fill("#placeholderDefLabel", "Styl odpovědi")
    page.click('#placeholderDefActions [data-def-action="save"]')
    expect(row).to_contain_text("Styl odpovědi")

    accept_next_dialog(page)
    row.locator("[data-delete-global]").click()
    expect(row).to_have_count(0)
    close_dialog(page, "#settingsDialog", "#closeSettingsButton")

    open_section(page, "#chatForm", "Podoba odpovědi")
    page.fill('#placeholderControls [data-placeholder="custom_instructions"]', "Odpověz ve verších.")
    ask(page, "Kdo byl Karel IV.?")
    assert "Odpověz ve verších." in llm.answer_calls[-1]["messages"][-1]["content"]


def create_local_prompt(page, name: str) -> None:
    """A copy of the selected profile, left open for editing in Settings."""

    page.click("#settingsButton")
    page.click("#newPromptButton")
    page.fill("#newPromptName", name)
    page.click("#createNewPromptButton")
    expect(page.locator("#promptPreset option:checked")).to_contain_text(name)
    expect(page.locator("#systemPrompt")).to_be_editable()


def test_local_prompt_create_edit_delete(page, llm: FakeLLM) -> None:
    open_page(page)
    create_local_prompt(page, "Můj profil")
    page.fill("#systemPrompt", "Jsi můj vlastní průvodce.")
    page.click("#savePromptButton")
    expect(page.locator("#promptPresetStatus")).to_contain_text("Uloženo lokálně")
    close_dialog(page, "#settingsDialog", "#closeSettingsButton")

    ask(page, "Kdo byl Karel IV.?")
    assert "můj vlastní průvodce" in llm.answer_calls[-1]["messages"][0]["content"]

    page.click("#settingsButton")
    accept_next_dialog(page)
    page.click("#deletePromptButton")
    expect(page.locator("#promptPresetStatus")).to_contain_text("smazán")
    expect(page.locator("#promptPreset option", has_text="Můj profil")).to_have_count(0)
    close_dialog(page, "#settingsDialog", "#closeSettingsButton")


def test_query_transform_action_and_rewritten_search(page, llm: FakeLLM) -> None:
    open_page(page)
    create_local_prompt(page, "S úpravou dotazu")
    open_section(page, "#settingsDialog", "Pokročilé nastavení profilu")
    page.check("#queryTransformEnabledToggle")
    page.click("#newQueryTransformActionButton")
    page.select_option("#queryTransformActionType", "llm")
    page.fill("#queryTransformActionId", "klicova-slova")
    page.fill("#queryTransformActionLabel", "Klíčová slova")
    page.fill("#queryTransformActionDescription", "Zkrátí dotaz.")
    page.fill("#queryTransformActionPrompt", "Zkrať dotaz: {question}")
    page.click("#saveQueryTransformActionButton")
    expect(page.locator("#queryTransformActionDialog")).not_to_be_visible()
    expect(page.locator("#queryTransformActionDefsList")).to_contain_text("Klíčová slova")
    close_dialog(page, "#settingsDialog", "#closeSettingsButton")

    question = "Kdo byl Karel IV.?"
    page.fill("#question", question)
    open_section(page, "#chatForm", "Pokročilé nastavení")
    row = page.locator('#queryTransformRows [data-action-row="klicova-slova"]')
    row.locator('[data-role="run"]').click()
    expect(row.locator('[data-role="result"]')).to_have_value("Karel IV. císař")
    expect(page.locator("#appliedQueryTransformNote")).to_contain_text("Karel IV. císař")

    page.click("#submitButton")
    expect(page.locator("#answer")).to_contain_text("český král")
    expect(page.locator("#submitButton")).to_be_enabled()
    assert deps.pipeline.retrievers.get("msearch").calls[-1]["query"] == "Karel IV. císař"
    assert question in llm.answer_calls[-1]["messages"][-1]["content"]
    assert len(llm.utility_calls) == 1


def test_custom_provider_is_offered(page) -> None:
    open_page(page)
    page.click("#settingsButton")
    page.click("#settingsAccessTab")
    page.fill("#customProviderName", "Moje API")
    page.fill("#customProviderBaseUrl", "https://my-llm.example.test/v1")
    page.fill("#customProviderDefaultModel", "my-model")
    close_dialog(page, "#settingsDialog", "#closeSettingsButton")

    # Typing the Base URL saves it; the provider list reads it on the next load.
    page.reload()
    expect(page.locator("#wpSelect option")).not_to_have_count(0)
    open_section(page, "#chatForm", "Model")
    page.select_option("#llmProvider", label="Moje API")
    expect(page.locator("#model")).to_have_value("my-model")


def test_theme_and_help(page) -> None:
    open_page(page)
    body = page.locator("body")
    expect(body).to_have_attribute("data-theme", "light")
    page.click("#themeToggle")
    expect(body).to_have_attribute("data-theme", "dark")
    page.reload()
    expect(body).to_have_attribute("data-theme", "dark")

    page.click("#helpButton")
    expect(page.locator("#helpDialog")).to_be_visible()
    close_dialog(page, "#helpDialog", "#closeHelpButton")


class StalledLLM(FakeLLM):
    """Streams the start of an answer, then waits until ``release`` is set."""

    def __init__(self) -> None:
        super().__init__()
        self.release = threading.Event()

    def stream_generate(self, *args, **kwargs) -> FakeStream:
        super().stream_generate(*args, **kwargs)
        release = self.release

        class Stalled(FakeStream):
            def __iter__(self):
                yield ANSWER_PART, "Začátek odpovědi. "
                release.wait(timeout=30)

        return Stalled([])


def test_cancel_a_running_answer(page) -> None:
    with fake_llm(StalledLLM()) as stalled:
        try:
            open_page(page)
            page.fill("#question", "Kdo byl Karel IV.?")
            page.click("#submitButton")
            expect(page.locator("#answer")).to_contain_text("Začátek odpovědi.")
            page.click("#cancelButton")
            expect(page.locator("#cancelButton")).to_be_hidden()
            expect(page.locator("#submitButton")).to_be_enabled()
        finally:
            stalled.release.set()


def test_import_browser_history_to_account(page, request) -> None:
    question = unique_question()
    open_page(page)
    ask(page, question)

    # The same browser, after the server has turned accounts on.
    request.getfixturevalue("accounts")
    email = f"{uuid.uuid4().hex[:8]}@example.test"
    auth.get_store().create_user(email, ADMIN_PASSWORD)
    page.goto("/")
    page.fill("input[type=email]", email)
    page.fill("input[type=password]", ADMIN_PASSWORD)
    page.locator("button[type=submit]").first.click()
    expect(page.locator("#wpSelect option")).not_to_have_count(0)

    page.click("#historyButton")
    expect(page.locator("#historyBrowserNotice")).to_be_visible()
    page.click("#historyBrowserNoticeSecondary")
    expect(page.locator("#historyBrowserNotice")).to_be_hidden()
    page.click("#historyStorageButton")
    page.check('#historyModeOptions input[value="server"]')
    expect(page.locator("#historyImportText")).to_contain_text("Dotazů: 1")
    page.click("#historyImportButton")
    expect(page.locator("#historyImportBox")).to_be_hidden()
    close_dialog(page, "#storageDialog", "#closeStorageButton")
    expect(page.locator("#historyList .history-item")).to_contain_text(question)
