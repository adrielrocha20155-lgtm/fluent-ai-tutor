"""Exercise the real SDK message types without opening a network connection."""
import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from google.genai import types
from server.gemini_live import GeminiLive


class LiveTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.live = GeminiLive("project", "region", "model")
        self.client = MagicMock()
        self.client.__enter__.return_value = self.client
        mock = patch.object(self.live, "_create_client", return_value=self.client)
        mock.start()
        self.addCleanup(mock.stop)
        self.connect = self.client.aio.live.connect
        self.connection = self.connect.return_value
        self.session = self.connection.__aenter__.return_value
        self.session.send_realtime_input = AsyncMock()
        self.session.send_tool_response = AsyncMock()
        self.audio, self.video, self.text = asyncio.Queue(), asyncio.Queue(), asyncio.Queue()
        self.play, self.stop = AsyncMock(), MagicMock()

    def stream(self, setup=None):
        return self.live.start_session(
            self.audio, self.video, self.text, self.play, self.stop, setup
        )

    async def test_handshake_transcripts_interruption_and_tool_call(self):
        async def turns():
            yield types.LiveServerMessage(server_content={
                "model_turn": {"parts": [{"inline_data": {"data": b"sample"}}]},
                "input_transcription": {"text": "I cook"},
                "output_transcription": {"text": "OK", "finished": True},
            })
            yield types.LiveServerMessage(server_content={
                "input_transcription": {"text": "ed", "finished": True},
                "interrupted": True, "turn_complete": True,
            })

        async def completion():
            yield types.LiveServerMessage(tool_call={"function_calls": [
                {"id": "a", "name": "complete_mission", "args": {"score": 4}},
            ]})

        async def end():
            return
            yield

        self.session.receive = MagicMock(side_effect=[turns(), completion(), end()])
        setup = {
            "generation_config": {"response_modalities": ["AUDIO"]},
            "realtime_input_config": {"automatic_activity_detection": {"silence_duration_ms": 2000}},
            "input_audio_transcription": {}, "output_audio_transcription": {},
            "system_instruction": {"parts": [{"text": "tutor"}]},
            "tools": {"function_declarations": [{"name": "complete_mission"}]},
        }
        stream = self.stream(setup)
        self.assertEqual(await anext(stream), {"setupComplete": True})
        self.connection.__aenter__.assert_awaited_once()
        config = self.connect.call_args.kwargs["config"]
        self.assertEqual(config.system_instruction.parts[0].text, "tutor")
        self.assertEqual(config.realtime_input_config.automatic_activity_detection.silence_duration_ms, 2000)
        self.assertIsNotNone(config.input_audio_transcription)
        self.assertIsNotNone(config.output_audio_transcription)
        self.assertEqual(config.tools[0].function_declarations[0].name, "complete_mission")
        events = [event async for event in stream]
        self.assertEqual(events, [
            {"serverContent": {"inputTranscription": {"text": "I cook", "finished": False}}},
            {"serverContent": {"outputTranscription": {"text": "OK", "finished": True}}},
            {"serverContent": {"inputTranscription": {"text": "ed", "finished": True}}},
            {"serverContent": {"interrupted": True}},
            {"serverContent": {"turnComplete": True}},
            {"toolCall": {"functionCalls": [
                {"name": "complete_mission", "args": {"score": 4}, "id": "a"}
            ]}},
        ])
        self.play.assert_awaited_once_with(b"sample")
        self.stop.assert_called_once_with()
        self.connection.__aexit__.assert_awaited_once()

    async def test_send_and_cancellation_release_resources(self):
        started = asyncio.Event()
        stopped = asyncio.Event()

        async def pending():
            try:
                started.set()
                await asyncio.Event().wait()
                yield
            finally:
                stopped.set()

        self.session.receive = pending
        self.audio.put_nowait(b"pcm")
        self.audio.put_nowait(None)
        self.video.put_nowait(b"jpeg")
        self.text.put_nowait("hint")
        stream = self.stream()
        await anext(stream)
        task = asyncio.create_task(anext(stream))
        await asyncio.wait_for(started.wait(), timeout=2)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(stopped.is_set())
        send = self.session.send_realtime_input
        send.assert_any_await(audio=types.Blob(data=b"pcm", mime_type="audio/pcm;rate=16000"))
        send.assert_any_await(video=types.Blob(data=b"jpeg", mime_type="image/jpeg"))
        send.assert_any_await(text="hint")
        send.assert_any_await(audio_stream_end=True)
        self.connection.__aexit__.assert_awaited_once()
        self.client.aio.__aexit__.assert_awaited_once()
        self.client.__exit__.assert_called_once()

    async def test_failure_before_handshake_never_announces_ready(self):
        self.connection.__aenter__.side_effect = OSError("private setup")
        with self.assertLogs("server.gemini_live") as logs:
            with self.assertRaisesRegex(RuntimeError, "^Gemini Live session failed$"):
                await anext(self.stream())
        self.assertNotIn("private setup", str(logs.output))

    async def test_send_failure_ends_silent_session(self):
        async def silent():
            await asyncio.Event().wait()
            yield

        self.session.receive = silent
        self.session.send_realtime_input.side_effect = ValueError("private speech")
        self.audio.put_nowait(b"sample")
        stream = self.stream()
        await anext(stream)
        with self.assertLogs("server.gemini_live") as logs:
            with self.assertRaisesRegex(RuntimeError, "^Gemini Live session failed$"):
                await asyncio.wait_for(anext(stream), timeout=2)
        self.assertNotIn("private speech", str(logs.output))
        self.connection.__aexit__.assert_awaited_once()
