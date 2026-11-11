"""Local retrieval: dense vectors in Qdrant plus BM25 over the chunk catalog.

Needs the ``local`` extra (``uv sync --extra local``). ``config`` is light and
always importable; ``build`` and the modules it uses load Qdrant, BM25 and,
once used, the embedding model. The registry imports them only when a local
retriever is built.
"""
