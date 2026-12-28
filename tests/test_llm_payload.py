import json
import unittest
from unittest.mock import patch

import httpx

from app.llm.client import OpenAICompatibleLLM, _chat_payload
from app.llm.config import parse_providers
from app.llm.providers import provider_stream_usage_urls


class LLMPayloadTests(unittest.TestCase):
    def test_omits_temperature_for_gpt5_models(self) -> None:
        payload = _chat_payload(
            model="openai/gpt-5-nano",
            messages=[{"role": "user", "content": "hello"}],
        )

        self.assertNotIn("temperature", payload)

    def test_keeps_temperature_for_regular_models(self) -> None:
        payload = _chat_payload(
            model="meta-llama/llama-3.3-70b-instruct",
            messages=[{"role": "user", "content": "hello"}],
        )

        self.assertEqual(payload["temperature"], 0.2)

    def test_stream_payload_keeps_stream_flag_without_temperature_for_gpt5(self) -> None:
        payload = _chat_payload(
            model="gpt-5-nano",
            messages=[{"role": "user", "content": "hello"}],
            stream=True,
        )

        self.assertTrue(payload["stream"])
        self.assertNotIn("temperature", payload)

    def test_token_counts_are_requested_only_from_providers_that_need_it(self) -> None:
        entries = parse_providers([
            {"id": "a", "base_url": "https://a.example/v1/", "stream_usage": True},
            {"id": "b", "base_url": "https://b.example/v1"},
        ])
        client = OpenAICompatibleLLM(
            "key", "m", "https://b.example/v1", stream_usage_urls=provider_stream_usage_urls(entries)
        )
        sent = []

        def handler(request):
            sent.append(json.loads(request.content))
            return httpx.Response(200, request=request, text="data: [DONE]\n\n")

        real_client = httpx.Client
        with patch(
            "app.llm.client.httpx.Client",
            side_effect=lambda **_: real_client(transport=httpx.MockTransport(handler)),
        ):
            for base_url in ("https://a.example/v1", "https://b.example/v1"):
                list(client.stream_generate([{"role": "user", "content": "hello"}], base_url=base_url))
        self.assertEqual(sent[0]["stream_options"], {"include_usage": True})
        self.assertNotIn("stream_options", sent[1])


if __name__ == "__main__":
    unittest.main()
