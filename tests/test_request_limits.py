import unittest

from pydantic import ValidationError

from app.models import ChatRequest, HISTORY_CONTENT_MAX_LENGTH, PROMPT_MAX_LENGTH, QUESTION_MAX_LENGTH, RetrieveRequest


class ChatRequestLimitTests(unittest.TestCase):
    def test_blank_questions_are_refused(self) -> None:
        for question in ("", "   ", "\n\t "):
            with self.assertRaises(ValidationError):
                ChatRequest(question=question)

    def test_normal_input_is_accepted(self) -> None:
        request = ChatRequest(
            question="Kdo byl Jan Hus?",
            system_prompt="s" * PROMPT_MAX_LENGTH,
            conversation_history=[{"role": "user", "content": "x" * HISTORY_CONTENT_MAX_LENGTH}],
        )
        self.assertEqual(request.question, "Kdo byl Jan Hus?")
        ChatRequest(question="q" * QUESTION_MAX_LENGTH)

    def test_oversized_fields_are_refused(self) -> None:
        with self.assertRaises(ValidationError):
            ChatRequest(question="q" * (QUESTION_MAX_LENGTH + 1))
        with self.assertRaises(ValidationError):
            ChatRequest(question="q", system_prompt="s" * (PROMPT_MAX_LENGTH + 1))
        with self.assertRaises(ValidationError):
            ChatRequest(question="q", user_prompt_template="s" * (PROMPT_MAX_LENGTH + 1))
        with self.assertRaises(ValidationError):
            ChatRequest(question="q", conversation_history=[{"role": "user", "content": "x" * (HISTORY_CONTENT_MAX_LENGTH + 1)}])
        with self.assertRaises(ValidationError):
            RetrieveRequest(question="q" * (QUESTION_MAX_LENGTH + 1))


if __name__ == "__main__":
    unittest.main()
