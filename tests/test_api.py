"""Exercise the real FastAPI routes with isolated SQLite and no cloud services."""
import asyncio
import json
import os
import tempfile
import threading
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient


TEST_ENV = {
    "DEV_MODE": "true", "PROJECT_ID": "test-project", "GEMINI_API_KEY": "test-key",
    "LEARNING_DB_PATH": ":memory:", "REDIS_URL": "", "RECAPTCHA_SITE_KEY": "",
    "SESSION_TIME_LIMIT": "4", "EVAL_MODEL": "test-model",
}
with patch.dict(os.environ, TEST_ENV), patch("dotenv.load_dotenv"):
    from server import db, feedback, main


LESSON = {"lesson_id": "a2-1", "level": "A2", "title": "Yesterday", "session_id": "session-1"}
TRANSCRIPT = [
    {"speaker": "Tutor", "text": "Where did you go?"},
    {"speaker": "Student", "text": "I went to home."},
]
REPORT = {
    "score": 4, "estimated_cefr": "B1", "cefr_score_0_100": 43,
    "level_reasoning": "Good use of past tense.", "went_well": ["I went"],
    "needs_work": [{"quote": "I went to home.", "correction": "I went home."}],
    "weak_areas": ["prepositions"], "homework": "Describe yesterday.", "summary_note": "Good work!",
}


def reply(content):
    return SimpleNamespace(text=json.dumps(content))


class ApiTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = stack.enter_context(tempfile.TemporaryDirectory())
        stack.enter_context(patch.dict(os.environ, TEST_ENV))
        stack.enter_context(patch.object(db, "DB_PATH", str(Path(directory) / "test.db")))
        stack.enter_context(patch.object(main, "valid_tokens", {}))
        self.live = stack.enter_context(patch.object(main, "GeminiLive"))
        client = stack.enter_context(patch.object(feedback.genai, "Client"))
        api = client.return_value.__enter__.return_value.aio.__aenter__.return_value
        self.generate = api.models.generate_content = AsyncMock()
        self.client = stack.enter_context(TestClient(main.app))

    def test_log_and_replay_create_one_lesson_and_one_review(self):
        self.generate.return_value = reply([{"front": "Eu fui para casa.", "back_answer": "I went home."}])
        payload = {**LESSON, **REPORT}
        original = self.client.post("/api/lessons/log", json=payload).json()
        retry = self.client.post("/api/lessons/log", json={**payload, "score": 1}).json()
        self.assertEqual(retry["record"]["id"], original["record"]["id"])
        self.assertEqual(retry["record"]["score"], 4)
        self.assertEqual(retry["profile"]["total_lessons"], 1)
        self.generate.assert_awaited_once()
        deck = self.client.get("/api/flashcards/due").json()
        self.assertEqual(deck["due_count"], 1)
        card = deck["due_cards"][0]
        self.assertEqual(card["source_lesson_id"], LESSON["lesson_id"])
        review = self.client.post(f"/api/flashcards/{card['id']}/review", json={"rating": "good"})
        self.assertEqual(review.json()["due_count"], 0)

    def test_evaluation_retries_malformed_json_and_reuses_saved_report(self):
        self.generate.side_effect = [reply({"score": 99}), reply(REPORT), reply([]), reply([])]
        payload = {**LESSON, "transcript": TRANSCRIPT}
        result = self.client.post("/api/lessons/evaluate", json=payload).json()
        self.assertIn("Student: I went to home.", result["record"]["transcript_summary"])
        self.assertEqual(result["profile"]["estimated_level"], "B1")
        self.assertEqual(result["profile"]["estimated_subscore"], 43)
        # Even if card generation is unavailable, use the tutor's correction.
        cards = self.client.get("/api/flashcards/due").json()["due_cards"]
        self.assertEqual([card["back_answer"] for card in cards], ["I went home."])
        self.generate.reset_mock()
        self.generate.side_effect = TimeoutError
        retry = self.client.post("/api/lessons/evaluate", json=payload).json()
        self.assertEqual(retry["record"]["id"], result["record"]["id"])
        self.generate.assert_not_awaited()
        self.assertEqual(len(self.client.get("/api/lessons/history").json()["history"]), 1)

    def test_missing_student_speech_does_not_affect_progress(self):
        for lines in [[], TRANSCRIPT[:1], [{"speaker": "Student", "text": "  "}]]:
            response = self.client.post("/api/lessons/evaluate", json={**LESSON, "transcript": lines})
            self.assertEqual(response.json()["status"], "incomplete")
        self.generate.assert_not_awaited()
        self.assertEqual(self.client.get("/api/lessons/profile").json()["total_lessons"], 0)

    def test_model_failure_does_not_invent_a_score(self):
        self.generate.side_effect = TimeoutError
        response = self.client.post("/api/lessons/evaluate", json={**LESSON, "transcript": TRANSCRIPT})
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.client.get("/api/lessons/history").json()["history"], [])
        self.assertEqual(self.client.get("/api/flashcards/due").json()["total_cards"], 0)

    def test_invalid_fields_are_rejected_before_writing(self):
        for path, body in [
            ("lessons/log", {**LESSON, "score": 6}),
            ("lessons/log", {**LESSON, "score": 4, "cefr_score_0_100": 101}),
            ("lessons/profile/level", {"level": "B4"}),
            ("flashcards/1/review", {"rating": "unknown"}),
        ]:
            with self.subTest(path=path, body=body):
                self.assertEqual(self.client.post(f"/api/{path}", json=body).status_code, 422)
        self.assertEqual(self.client.get("/api/lessons/history?limit=-1").status_code, 422)
        self.assertEqual(self.client.get("/api/lessons/profile").json()["total_lessons"], 0)

    def test_invalid_setup_and_expired_tokens_do_not_start_a_session(self):
        token = self.client.post("/api/auth", json={}).json()["session_token"]
        with self.client.websocket_connect(f"/ws?token={token}") as ws:
            ws.send_json({"setup": None})
            self.assertEqual(ws.receive()["code"], 1008)
        main.valid_tokens["expired"] = 0
        for url in ["/ws", "/ws?token=expired", f"/ws?token={token}"]:
            with self.client.websocket_connect(url) as ws:
                self.assertEqual(ws.receive()["code"], 4003)
        self.live.assert_not_called()

    def test_socket_forwards_pcm_and_plain_text_and_cancels_on_disconnect(self):
        stopped = threading.Event()

        async def session(audio_input_queue, text_input_queue, audio_output_callback, **kwargs):
            try:
                yield {"setupComplete": True}
                await audio_output_callback(await audio_input_queue.get())
                yield {"echo": await text_input_queue.get()}
                await asyncio.Event().wait()
            finally:
                stopped.set()

        self.live.return_value.start_session.side_effect = session
        token = self.client.post("/api/auth", json={}).json()["session_token"]
        with self.client.websocket_connect(f"/ws?token={token}") as ws:
            ws.send_json({"setup": {"input_audio_transcription": {}}})
            self.assertEqual(ws.receive_json(), {"setupComplete": True})
            ws.send_bytes(b"pcm")
            self.assertEqual(ws.receive_bytes(), b"pcm")
            ws.send_json({"client_content": {"turns": [{"parts": [{"text": "Please slow down."}]}]}})
            self.assertEqual(ws.receive_json(), {"echo": "Please slow down."})
            ws.close()
            self.assertTrue(stopped.wait(timeout=2), "Live session still running after disconnect")
        with self.client.websocket_connect(f"/ws?token={token}") as ws:
            self.assertEqual(ws.receive()["code"], 4003)
