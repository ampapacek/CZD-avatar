import asyncio
import threading
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main


def _collection_refreshes() -> list[bool]:
    """The `force_refresh` of each collection discovery the app has asked for."""

    return main.pipeline.retrievers.get("msearch").collection_refreshes


def _wait_for(predicate, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


class StartupPrewarmTests(unittest.TestCase):
    def test_lifespan_warms_both_discoveries_off_the_request_path(self) -> None:
        # The two slow round-trips `/settings` needs — the provider catalogues
        # and the live mSearch collection list — are fetched at startup so the
        # browser's first request usually finds them cached.
        with patch.object(main, "_refresh_provider_state") as refresh:
            with TestClient(main.app):
                self.assertTrue(_wait_for(lambda: refresh.called and _collection_refreshes()))

        refresh.assert_called_once_with()
        self.assertEqual(_collection_refreshes(), [False])

    def test_a_prewarm_that_fails_does_not_break_startup(self) -> None:
        # Discovery is best-effort: an unreachable provider must leave the app
        # serving, with the request path free to retry.
        with patch.object(main, "_refresh_provider_state", side_effect=RuntimeError("no network")):
            with TestClient(main.app) as client:
                self.assertTrue(_wait_for(_collection_refreshes))
                self.assertEqual(client.get("/health").status_code, 200)

    def test_refreshes_never_overlap(self) -> None:
        # A refresh rebuilds several module globals in place, and the startup
        # prewarm runs alongside request threads, so two must never interleave.
        in_flight = 0
        peak = 0
        counter_lock = threading.Lock()

        def slow_refresh(force_model_refresh: bool) -> None:
            nonlocal in_flight, peak
            with counter_lock:
                in_flight += 1
                peak = max(peak, in_flight)
            time.sleep(0.05)
            with counter_lock:
                in_flight -= 1

        with patch.object(main, "_refresh_provider_state_locked", side_effect=slow_refresh):
            threads = [
                threading.Thread(target=main._refresh_provider_state) for _ in range(4)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()

        self.assertEqual(peak, 1)


class DiscoveryLoopTests(unittest.TestCase):
    def _run_loop(self, interval: float, until) -> None:
        async def run() -> None:
            task = asyncio.create_task(main._discovery_loop(interval))
            deadline = time.monotonic() + 5.0
            while not until() and not task.done() and time.monotonic() < deadline:
                await asyncio.sleep(0.005)
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

        asyncio.run(run())

    def test_loop_forces_a_refresh_and_survives_failures(self) -> None:
        # After startup the loop keeps re-fetching on its own, forced, so a
        # request never finds the caches expired. A failing round is logged
        # and the next one still runs.
        with (
            patch.object(main, "_refresh_provider_state"),
            patch.object(
                main, "_refresh_provider_state_in_background", side_effect=[RuntimeError("down"), None, None]
            ) as background,
        ):
            self._run_loop(0.01, lambda: background.call_count >= 2)

        self.assertGreaterEqual(background.call_count, 2)
        # Startup asks for the cached list, every later round forces a re-fetch.
        refreshes = _collection_refreshes()
        self.assertEqual(refreshes[0], False)
        self.assertIn(True, refreshes[1:])

    def test_zero_interval_only_runs_startup_discovery(self) -> None:
        with (
            patch.object(main, "_refresh_provider_state") as refresh,
            patch.object(main, "_refresh_provider_state_in_background") as background,
        ):
            self._run_loop(0, lambda: False)

        refresh.assert_called_once_with()
        background.assert_not_called()
        self.assertEqual(_collection_refreshes(), [False])

    def test_background_fetch_does_not_hold_the_settings_lock(self) -> None:
        # `/settings` takes the provider lock on every call; the slow forced
        # fetch must run outside it or every page load would wait for it.
        held_during_fetch = []

        def fake_load(*args, force_model_refresh: bool = False, **kwargs):
            if force_model_refresh:
                held_during_fetch.append(main._provider_state_lock.locked())
            return []

        with (
            patch.object(main, "load_provider_configs", side_effect=fake_load),
            patch.object(main, "_refresh_provider_state") as refresh,
        ):
            main._refresh_provider_state_in_background()

        self.assertEqual(held_during_fetch, [False])
        refresh.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
