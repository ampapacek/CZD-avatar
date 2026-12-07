"""Serve a synchronous event generator without leaking it on client disconnect."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
import threading
from typing import TypeVar

import anyio
from starlette.concurrency import run_in_threadpool

T = TypeVar("T")

_END = object()


async def iterate_and_close(events: Iterator[T]) -> AsyncIterator[T]:
    """Yield the items of a blocking generator and always close it afterwards.

    Starlette runs a plain iterator in a thread but never closes it when the
    client goes away, so the turn would stay open (upstream stream, concurrency
    slot) until garbage collection. Here cancellation or ``aclose`` reaches the
    ``finally``, which closes the generator and so raises ``GeneratorExit``
    inside it. A cancelled ``await`` does not stop a ``next`` call already
    running in its thread, so a lock makes the close wait for that call.
    """

    lock = threading.Lock()

    def step() -> object:
        with lock:
            return next(events, _END)

    def finish() -> None:
        with lock:
            events.close()

    try:
        while True:
            item = await run_in_threadpool(step)
            if item is _END:
                break
            yield item
    finally:
        if hasattr(events, "close"):
            with anyio.CancelScope(shield=True):
                await run_in_threadpool(finish)
