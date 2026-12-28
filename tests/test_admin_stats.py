import json
import tempfile
import unittest
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.accounts import quota_day
from app.analytics import AnalyticsWriter
from app.api import admin_stats, deps
from app.usage_stats import RecentEvents, build_stats, event_day, load_events
from tests.test_auth import AuthTestCase

TODAY = date(2026, 12, 28)


def day(days_ago: int) -> str:
    return (TODAY - timedelta(days=days_ago)).isoformat()


def question(days_ago: int = 0, **fields):
    return {
        "event": "turn", "operation": "chat", "day": day(days_ago), "source": "ui", "status": "ok",
        "wp_id": "WP1", "provider": "p1", "requested_model": "m1", "prompt_kind": "builtin", "prompt_id": "teacher",
        **fields,
    }


def call(days_ago: int = 0, **fields):
    return {
        "event": "upstream_call", "day": day(days_ago), "source": "ui", "status": "ok",
        "provider": "p1", "requested_model": "m1", "input_tokens": 100, "output_tokens": 10, "cost": None,
        **fields,
    }


def stats(events, days=7, **options):
    return build_stats(events, today=TODAY, days=days, **options)


class BuildStatsTests(unittest.TestCase):
    def test_periods_include_today_and_do_not_overlap(self) -> None:
        result = stats([question(0), question(6), question(7), question(13), question(14)])
        self.assertEqual((result["current"]["from"], result["current"]["to"]), (day(6), day(0)))
        self.assertEqual((result["previous"]["from"], result["previous"]["to"]), (day(13), day(7)))
        self.assertEqual((result["current"]["questions"], result["previous"]["questions"]), (2, 2))

    def test_kinds_of_questions(self) -> None:
        result = stats([
            question(),
            question(cache_hit=True),
            question(is_follow_up=True),
            question(status="error"),
            question(status="cancelled"),
            question(operation="retrieve_only", provider=None),
        ])
        current = result["current"]
        self.assertEqual(
            {name: current[name] for name in ("questions", "cached", "follow_ups", "failed", "retrieval_only")},
            {"questions": 5, "cached": 1, "follow_ups": 1, "failed": 1, "retrieval_only": 1},
        )
        self.assertEqual(sum(row["questions"] for row in result["providers"]), 5)

    def test_first_prepared_and_own_questions_without_follow_ups(self) -> None:
        first = {"is_prepared_question": True, "is_default_question": True}
        prepared = {"is_prepared_question": True, "is_default_question": False}
        own = {"is_prepared_question": False, "is_default_question": False}
        events = [
            question(**first), question(**first, cache_hit=True), question(**first, provider="p2"),
            question(**prepared), question(**prepared, is_follow_up=True),
            question(**own, status="error"), question(**own, is_follow_up=True), question(**own, source="api"),
            question(8, **own),
            question(**own, operation="retrieve_only", provider=None),
        ]
        result = stats(events)
        self.assertEqual(result["current"]["question_kinds"], {"first": 3, "prepared": 1, "own": 1})
        self.assertEqual(result["previous"]["question_kinds"], {"first": 0, "prepared": 0, "own": 1})
        self.assertEqual(stats(events, app_only=False)["current"]["question_kinds"]["own"], 2)
        self.assertEqual(
            stats(events, provider="p2")["current"]["question_kinds"], {"first": 1, "prepared": 0, "own": 0}
        )

    def test_tokens_prefer_the_providers_counts_and_add_cached_answers(self) -> None:
        current = stats([
            question(),
            call(input_tokens_estimated=999, output_tokens_estimated=999),
            call(input_tokens=None, output_tokens=0, input_tokens_estimated=50, output_tokens_estimated=5),
            question(cache_hit=True, estimated_total_input_tokens=1000, answer_tokens_estimated=200),
            question(cache_hit=True, status="cancelled", estimated_total_input_tokens=None),
        ])["current"]
        self.assertEqual(current["tokens_without_cache"], 160)
        self.assertEqual(current["tokens"], 1360)

    def test_cost_is_summed_over_calls_and_none_when_nobody_reports_one(self) -> None:
        self.assertIsNone(stats([question(), call()])["current"]["cost"])
        self.assertEqual(stats([call(cost=0)])["current"]["cost"], 0)
        self.assertEqual(stats([call(cost=0.1), call(cost=0.2, purpose="query_rewrite"), call()])["current"]["cost"], 0.3)

    def test_cost_of_users_own_keys_is_a_part_of_the_cost(self) -> None:
        own = call(cost=0.2, key_source="browser")
        result = stats([call(cost=0.1, key_source="server"), own, call(key_source="browser")])
        self.assertEqual((result["current"]["cost"], result["current"]["cost_own_keys"]), (0.3, 0.2))
        self.assertEqual(result["models"][0]["cost_own_keys"], 0.2)
        self.assertIsNone(stats([call(cost=0.1, key_source="server")])["current"]["cost_own_keys"])
        # A previous period that is not covered has neither.
        old = call(9)
        del old["cost"]
        self.assertIsNone(stats([old, {**own, "day": day(8)}])["previous"]["cost_own_keys"])

    def test_cost_says_since_when_it_is_recorded(self) -> None:
        old = call(4)
        del old["cost"]
        partial = stats([old, call(3), call(2, cost=0.5)])
        self.assertEqual((partial["current"]["cost"], partial["current"]["cost_since"]), (0.5, day(3)))
        # The old calls count under any filter: they tell what was recorded, not what was used.
        self.assertEqual(stats([old, call(2, provider="p2", cost=0.5)], provider="p2")["current"]["cost_since"], day(2))
        self.assertIsNone(stats([call(2, cost=0.5)])["current"]["cost_since"])
        # The same calls as the previous period: a partial cost is no comparison.
        before = [{**event, "day": day(9)} for event in (old, call(cost=0.5))]
        self.assertIsNone(stats(before)["previous"]["cost"])
        self.assertEqual(stats(before[1:])["previous"]["cost"], 0.5)

    def test_app_only_and_provider_filters(self) -> None:
        events = [
            question(), call(cost=1),
            question(provider="p2"), call(provider="p2", cost=2),
            question(source="api", provider="p3"), call(source="api", provider="p3", cost=4),
            question(operation="retrieve_only", provider=None),
        ]
        app, everything = stats(events), stats(events, app_only=False)
        self.assertEqual((app["current"]["questions"], app["current"]["cost"]), (2, 3))
        self.assertEqual((everything["current"]["questions"], everything["current"]["cost"]), (3, 7))
        self.assertEqual(app["used_providers"], ["p1", "p2"])
        one = stats(events, provider="p2")
        self.assertEqual((one["current"]["questions"], one["current"]["cost"]), (1, 2))
        self.assertIsNone(one["current"]["retrieval_only"])
        self.assertEqual([row["id"] for row in one["providers"]], ["p2"])
        self.assertEqual(one["used_providers"], ["p1", "p2"])

    def test_cache_warming_is_counted_under_both_sources(self) -> None:
        events = [
            question(), question(source="api"), question(source="cache_warming"),
            question(source="cache_warming", provider="p2"), call(source="cache_warming", cost=1),
        ]
        app, everything = stats(events)["current"], stats(events, app_only=False)["current"]
        self.assertEqual((app["questions"], app["cache_warming"], app["cost"]), (1, 2, None))
        self.assertEqual((everything["questions"], everything["cache_warming"], everything["cost"]), (4, 2, 1))
        self.assertEqual(stats(events, provider="p2")["current"]["cache_warming"], 1)

    def test_by_day_has_every_day_split_by_wp(self) -> None:
        result = stats([question(0), question(0, wp_id="WP2"), question(2)])
        self.assertEqual([row["day"] for row in result["by_day"]], [day(n) for n in range(6, -1, -1)])
        self.assertEqual(result["by_day"][-1], {"day": day(0), "questions": 2, "wps": {"WP1": 1, "WP2": 1}})
        self.assertEqual(result["by_day"][-2], {"day": day(1), "questions": 0, "wps": {}})
        self.assertEqual(result["wps"], [{"id": "WP1", "questions": 2}, {"id": "WP2", "questions": 1}])

    def test_models_beyond_the_top_seven_are_one_row(self) -> None:
        events = [question(requested_model=f"m{n}") for n in range(9) for _ in range(9 - n)]
        events += [call(requested_model="m8", cost=0.5), question(10, requested_model="not in this period")]
        result = stats(events)
        self.assertEqual([row["model"] for row in result["models"]], [f"m{n}" for n in range(7)])
        other = result["other_models"]
        self.assertEqual((other["models"], other["questions"], other["cost"]), (2, 3, 0.5))
        self.assertIsNone(stats([question()])["other_models"])

    def test_the_same_model_of_two_providers_is_two_rows(self) -> None:
        self.assertEqual(len(stats([question(), question(provider="p2")])["models"]), 2)

    def test_users_own_prompts_are_one_row(self) -> None:
        result = stats([
            question(prompt_kind="custom", prompt_id="local-abc"),
            question(prompt_kind="custom", prompt_id="draft-1"),
            question(prompt_kind="custom", prompt_id=None),
            question(prompt_kind="shared", prompt_id="shared-1"),
        ])
        self.assertEqual(result["prompts"], [{"id": None, "questions": 3}, {"id": "shared-1", "questions": 1}])

    def test_no_events(self) -> None:
        result = stats([])
        self.assertEqual((result["current"]["questions"], result["current"]["cost"]), (0, None))
        self.assertEqual((len(result["by_day"]), result["models"], result["other_models"]), (7, [], None))


class EventFileTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.directory = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def write(self, ts: str, **fields) -> None:
        with (self.directory / f"usage-{ts[:7]}.jsonl").open("a", encoding="utf-8") as file:
            file.write(json.dumps({"schema_version": 1, "event": "turn", "ts": ts, **fields}) + "\n")

    def test_days_are_prague_days(self) -> None:
        self.assertEqual(event_day({"ts": "2026-12-27T22:59:59.000Z"}), "2026-12-27")
        self.assertEqual(event_day({"ts": "2026-12-27T23:00:00.000Z"}), "2026-12-28")
        self.assertEqual(event_day({"ts": "2026-07-01T22:00:00.000Z"}), "2026-07-02")
        self.assertEqual(event_day({"ts": "nonsense"}), "")

    def test_a_missing_file_is_skipped(self) -> None:
        with self.assertLogs("app.usage_stats", "WARNING"):
            self.assertEqual(load_events([self.directory / "usage-2026-01.jsonl"]), ([], 1))

    def test_only_the_needed_months_and_fields_are_loaded(self) -> None:
        # 180 days up to 29 December start on 3 July, up to 27 December on 1 July.
        self.write("2026-06-30T23:00:00Z", client_id="browser", session_id="tab", wp_id="WP1")
        self.assertEqual(RecentEvents().get(self.directory, date(2026, 12, 29)), [])
        self.assertEqual(
            RecentEvents().get(self.directory, date(2026, 12, 27)),
            [{"event": "turn", "wp_id": "WP1", "day": "2026-07-01"}],
        )

    def test_files_are_read_again_after_a_minute(self) -> None:
        recent = RecentEvents()
        with patch("app.usage_stats.time.monotonic") as clock:
            clock.return_value = 1000.0
            self.assertEqual(recent.get(self.directory, TODAY), [])
            self.write("2026-12-28T10:00:00Z")
            clock.return_value = 1059.0
            self.assertEqual(recent.get(self.directory, TODAY), [])
            clock.return_value = 1060.0
            self.assertEqual(len(recent.get(self.directory, TODAY)), 1)


class AdminStatsEndpointTests(AuthTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.directory = Path(self.tmp.name) / "events"
        for item in (
            patch.object(deps, "analytics", AnalyticsWriter(True, self.directory, "test")),
            patch.object(admin_stats, "recent_events", RecentEvents()),
            patch.object(deps.settings, "prompt_presets_path", Path(self.tmp.name) / "presets.json"),
        ):
            item.start()
            self.patches.append(item)

    def write(self, **fields) -> None:
        now = datetime.now(UTC)
        event = {
            "schema_version": 1, "ts": now.isoformat(), "client_id": "secret-browser", "session_id": "secret-session",
            "turn_id": "secret-turn", "question_hash": "secret-hash", "source": "ui", **fields,
        }
        deps.analytics.write(event, now=now)

    def write_question(self, **fields) -> None:
        self.write(**{
            "event": "turn", "operation": "chat", "status": "ok", "wp_id": "WP1-historie", "provider": "test",
            "requested_model": "test-model", "prompt_kind": "builtin", "prompt_id": "wp1-ucitel", **fields,
        })

    def test_only_admins_may_read_it(self) -> None:
        self.assertEqual(self.client.get("/admin/stats").status_code, 401)
        self.login("jan@seznam.cz", "user password")
        self.assertEqual(self.client.get("/admin/stats").status_code, 403)
        self.login("admin@seznam.cz", "admin password")
        self.assertEqual(self.client.get("/admin/stats").status_code, 200)

    def test_shared_admin_password_is_not_enough(self) -> None:
        with patch.object(deps.settings, "admin_password", "s3cret"):
            self.login("jan@seznam.cz", "user password")
            response = self.client.get("/admin/stats", headers={"X-Admin-Password": "s3cret"})
        self.assertEqual(response.status_code, 403)

    def test_the_page_is_only_for_admins(self) -> None:
        logged_out = self.client.get("/admin", follow_redirects=False)
        self.assertEqual((logged_out.status_code, logged_out.headers["location"]), (303, "login"))
        self.login("jan@seznam.cz", "user password")
        user = self.client.get("/admin", follow_redirects=False)
        self.assertEqual((user.status_code, user.headers["location"]), (303, "./"))
        self.login("admin@seznam.cz", "admin password")
        page = self.client.get("/admin", follow_redirects=False)
        self.assertEqual((page.status_code, page.headers["cache-control"]), (200, "no-cache"))
        self.assertIn("static/admin.bundle.js?v=", page.text)
        self.assertNotIn("?v=auto", page.text)

    def test_there_is_no_page_without_accounts(self) -> None:
        with patch.object(deps.settings, "auth_enabled", False):
            response = self.client.get("/admin", follow_redirects=False)
        self.assertEqual((response.status_code, response.headers["location"]), (303, "./"))

    def test_numbers_names_and_no_browser_ids(self) -> None:
        (Path(self.tmp.name) / "presets.json").write_text(
            json.dumps({"presets": [{"id": "shared-1", "name": "Sdílený", "wp_id": "WP2-média"}]}), encoding="utf-8"
        )
        self.write_question()
        self.write_question()
        self.write_question(prompt_kind="shared", prompt_id="shared-1", provider="removed", wp_id="WP-old")
        self.write_question(source="api", prompt_kind="custom", prompt_id="local-secret")
        self.write(event="upstream_call", provider="test", requested_model="test-model", input_tokens=7, output_tokens=3, cost=0.25)
        self.store.consume_request(self.user, 10)
        self.store.consume_request(self.user, 10)
        self.store.consume_request(self.admin, 10, day=(date.fromisoformat(quota_day()) - timedelta(days=30)).isoformat())
        self.login("admin@seznam.cz", "admin password")

        response = self.client.get("/admin/stats")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual((body["source"], body["days"], body["provider"]), ("app", 30, None))
        self.assertEqual(
            {name: body["current"][name] for name in ("questions", "tokens", "cost", "active_users")},
            {"questions": 3, "tokens": 10, "cost": 0.25, "active_users": 1},
        )
        self.assertEqual(body["previous"]["active_users"], 1)
        self.assertEqual([row["label"] for row in body["wps"]], ["WP1 – Historie", "WP-old"])
        self.assertEqual([row["name"] for row in body["providers"]], ["Test provider", "removed"])
        self.assertEqual(body["models"][0]["provider_name"], "Test provider")
        self.assertEqual(body["models"][0]["display_name"], "")
        self.assertEqual(
            body["prompts"],
            [
                {"id": "wp1-ucitel", "questions": 2, "name": "Učitel", "wp_id": "WP1-historie"},
                {"id": "shared-1", "questions": 1, "name": "Sdílený", "wp_id": "WP2-média"},
            ],
        )
        self.assertEqual(body["used_providers"], [{"id": "removed", "name": "removed"}, {"id": "test", "name": "Test provider"}])

        everything = self.client.get("/admin/stats", params={"source": "all", "days": 7, "provider": "test"})
        self.assertEqual(everything.json()["current"]["questions"], 3)
        for text in (response.text, everything.text):
            self.assertNotIn("secret", text)
            self.assertNotIn("client_id", text)
            self.assertNotIn("seznam.cz", text)

    def test_bad_parameters_are_refused(self) -> None:
        self.login("admin@seznam.cz", "admin password")
        for query in ("days=8", "days=x", "source=ui"):
            self.assertEqual(self.client.get(f"/admin/stats?{query}").status_code, 422, query)


class AccountsOffTests(unittest.TestCase):
    def test_there_are_no_statistics_without_accounts(self) -> None:
        self.assertEqual(TestClient(main.app).get("/admin/stats").status_code, 404)
