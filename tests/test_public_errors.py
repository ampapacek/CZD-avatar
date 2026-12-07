import unittest

import httpx

from app.chat.errors import public_error
from app.llm.client import BUSY_MESSAGE, LLMBusyError


class PublicErrorTests(unittest.TestCase):
    def test_unknown_error_text_is_not_leaked_and_carries_a_code(self) -> None:
        message = public_error(RuntimeError("secret detail at /srv/app key=abc"))
        self.assertNotIn("secret", message)
        self.assertNotIn("/srv", message)
        self.assertIn("kód ", message)

    def test_timeouts_and_transport_errors_have_fixed_messages(self) -> None:
        request = httpx.Request("GET", "https://internal.example/search")
        timeout = public_error(httpx.ReadTimeout("", request=request))
        self.assertTrue(timeout)
        self.assertNotIn("internal.example", timeout)
        status_error = httpx.HTTPStatusError(
            "500 for https://internal.example/search", request=request, response=httpx.Response(500, request=request)
        )
        message = public_error(status_error)
        self.assertNotIn("http", message.lower())
        self.assertNotEqual(timeout, message)

    def test_intentional_messages_pass_through(self) -> None:
        self.assertEqual(public_error(LLMBusyError(BUSY_MESSAGE)), BUSY_MESSAGE)
        busy = f"{BUSY_MESSAGE} Zkus to později. (HTTP 429)"
        self.assertEqual(public_error(RuntimeError(busy)), busy)
        reason = "LLM request failed (400): context too long"
        self.assertEqual(public_error(RuntimeError(reason)), reason)


if __name__ == "__main__":
    unittest.main()
