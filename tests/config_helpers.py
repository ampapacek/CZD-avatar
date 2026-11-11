"""Changing the active instance config and the app's reranker inside a test.

tests/conftest.py puts the fixture's instance config back after every test.
"""

from __future__ import annotations

import unittest
from dataclasses import replace
from typing import Any

from app import instance as app_instance
from app.api import deps
from app.retrieval.reranker import CrossEncoderReranker, RerankerConfig


def configure(*, top_k: int | None = None, **retrievers: dict[str, Any]) -> None:
    """Make the active instance config the current one with ``top_k`` and the
    given settings of the named retrievers (``msearch={"mode": "keyword"}``)."""

    instance = app_instance.instance_config()
    entries = [
        replace(entry, config=replace(entry.config, **retrievers[entry.id])) if entry.id in retrievers else entry
        for entry in instance.retrievers
    ]
    retrieval = instance.retrieval if top_k is None else replace(instance.retrieval, top_k=top_k)
    app_instance.set_instance_config(replace(instance, retrievers=entries, retrieval=retrieval))


def retriever_config(retriever_id: str) -> Any:
    return app_instance.instance_config().retriever(retriever_id).config


class _LengthModel:
    """A cross-encoder stand-in: a longer text scores higher."""

    def predict(self, pairs, batch_size=16, show_progress_bar=False):
        return [float(len(text)) for _, text in pairs]


def use_reranker(test: unittest.TestCase, **config: Any) -> CrossEncoderReranker:
    """Give the app a reranker with a stand-in model until the test ends."""

    reranker = CrossEncoderReranker(RerankerConfig(**{"model": "test/reranker", **config}), model=_LengthModel())
    previous = deps.pipeline.reranker
    deps.pipeline.reranker = reranker
    test.addCleanup(setattr, deps.pipeline, "reranker", previous)
    return reranker
