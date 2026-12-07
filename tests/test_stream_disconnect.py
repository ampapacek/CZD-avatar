import asyncio
import threading
import time
import unittest

from app.api.streaming import iterate_and_close


def _events(closed: threading.Event):
    try:
        for index in range(100):
            yield index
    finally:
        closed.set()


class IterateAndCloseTests(unittest.TestCase):
    def test_yields_everything_then_closes(self) -> None:
        async def run():
            closed = threading.Event()
            items = [item async for item in iterate_and_close(_events(closed))]
            return items, closed.is_set()

        items, closed = asyncio.run(run())
        self.assertEqual(items, list(range(100)))
        self.assertTrue(closed)

    def test_aclose_closes_the_source_generator(self) -> None:
        async def run():
            closed = threading.Event()
            stream = iterate_and_close(_events(closed))
            self.assertEqual(await stream.__anext__(), 0)
            await stream.aclose()
            return closed.is_set()

        self.assertTrue(asyncio.run(run()))

    def test_cancelling_while_waiting_for_an_event_closes_the_source(self) -> None:
        def slow_events(closed: threading.Event, waiting: threading.Event):
            try:
                yield 0
                waiting.set()
                time.sleep(0.3)
                yield 1
            finally:
                closed.set()

        async def run():
            closed, waiting = threading.Event(), threading.Event()

            async def consume():
                async for _ in iterate_and_close(slow_events(closed, waiting)):
                    pass

            task = asyncio.create_task(consume())
            while not waiting.is_set():
                await asyncio.sleep(0.01)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            return closed.is_set()

        self.assertTrue(asyncio.run(run()))

    def test_dropping_the_stream_after_a_cancelled_send_closes_the_source(self) -> None:
        async def run():
            closed = threading.Event()
            started = asyncio.Event()

            async def consume():
                async for _ in iterate_and_close(_events(closed)):
                    started.set()
                    await asyncio.sleep(10)

            task = asyncio.create_task(consume())
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            for _ in range(50):
                if closed.is_set():
                    break
                await asyncio.sleep(0.02)
            return closed.is_set()

        self.assertTrue(asyncio.run(run()))


if __name__ == "__main__":
    unittest.main()
