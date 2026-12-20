# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import asyncio
import inspect
import logging
import os
from typing import Callable, Optional

from google import genai
from google.genai import types

logger = logging.getLogger(__name__)


def _live_config(setup: dict) -> types.LiveConnectConfig:
    """Translate the browser setup, keeping credentials and model selection server-side."""
    generation = setup.get("generation_config", {})
    instruction = setup.get("system_instruction")
    tools = setup.get("tools", {}).get("function_declarations")
    return types.LiveConnectConfig(
        response_modalities=generation.get("response_modalities", [types.Modality.AUDIO]),
        speech_config=generation.get("speech_config"),
        system_instruction=types.Content(parts=[
            types.Part(text=part["text"]) for part in instruction["parts"]
        ]) if instruction else None,
        tools=[types.Tool(function_declarations=tools)] if tools else None,
        proactivity=setup.get("proactivity"),
        realtime_input_config=setup.get("realtime_input_config"),
        input_audio_transcription=(
            types.AudioTranscriptionConfig(language_codes=["en-US"])
            if "input_audio_transcription" in setup
            else None
        ),
        output_audio_transcription=(
            types.AudioTranscriptionConfig() if "output_audio_transcription" in setup else None
        ),
        context_window_compression=types.ContextWindowCompressionConfig(
            sliding_window=types.SlidingWindow()
        ),
    )


async def _notify(callback, *args):
    result = callback(*args)
    if inspect.isawaitable(result):
        await result


async def _send_input(session, queue, kind, mime_type=None):
    while True:
        data = await queue.get()
        if kind == "audio" and data is None:
            await session.send_realtime_input(audio_stream_end=True)
            continue
        if mime_type:
            data = types.Blob(data=data, mime_type=mime_type)
        await session.send_realtime_input(**{kind: data})


async def _receive(session, responses):
    # The SDK's receive() iterator stops at the end of each individual turn.
    while True:
        received = False
        async for response in session.receive():
            received = True
            await responses.put(response)
        if not received:
            await responses.put(None)
            return


class GeminiLive:
    def __init__(self, project_id: str, location: str, model: str, input_sample_rate: int = 16000):
        self.project_id = project_id
        self.location = location
        self.model = model
        self.input_sample_rate = input_sample_rate
        self.tool_mapping = {}

    def _create_client(self):
        api_key = os.getenv("GEMINI_API_KEY")
        if api_key and api_key not in {"your-api-key", "your_api_key_here"}:
            return genai.Client(api_key=api_key, http_options={"api_version": "v1alpha"})
        return genai.Client(vertexai=True, project=self.project_id, location=self.location)

    def register_tool(self, func: Callable):
        self.tool_mapping[func.__name__] = func
        return func

    async def _tool_events(self, session, calls):
        responses = []
        browser_calls = []
        for call in calls:
            func = self.tool_mapping.get(call.name)
            args = call.args or {}
            if func is None:
                browser_calls.append({"name": call.name, "args": args, "id": call.id})
                continue

            try:
                if inspect.iscoroutinefunction(func):
                    result = await func(**args)
                else:
                    result = await asyncio.to_thread(func, **args)
            except Exception as exc:
                logger.warning("Live tool failed (%s)", type(exc).__name__)
                result = "Error: tool unavailable"

            responses.append(types.FunctionResponse(
                name=call.name, id=call.id, response={"result": result}
            ))
            yield {"type": "tool_call", "name": call.name, "args": args, "result": result}

        if browser_calls:
            yield {"toolCall": {"functionCalls": browser_calls}}
        if responses:
            await session.send_tool_response(function_responses=responses)

    async def _events(self, session, response, on_audio, on_interrupt):
        content = response.server_content
        if content:
            if content.model_turn and not content.interrupted:
                for part in content.model_turn.parts or []:
                    if part.inline_data and part.inline_data.data:
                        await _notify(on_audio, part.inline_data.data)

            for key, transcript in (
                ("inputTranscription", content.input_transcription),
                ("outputTranscription", content.output_transcription),
            ):
                if transcript and (transcript.text or transcript.finished):
                    yield {"serverContent": {key: {
                        "text": transcript.text or "",
                        "finished": bool(transcript.finished),
                    }}}

            if content.interrupted:
                if on_interrupt:
                    await _notify(on_interrupt)
                yield {"serverContent": {"interrupted": True}}
            if content.turn_complete:
                yield {"serverContent": {"turnComplete": True}}

        if response.tool_call:
            async for event in self._tool_events(session, response.tool_call.function_calls or []):
                yield event

    async def start_session(
        self,
        audio_input_queue: asyncio.Queue,
        video_input_queue: asyncio.Queue,
        text_input_queue: asyncio.Queue,
        audio_output_callback: Callable,
        audio_interrupt_callback: Optional[Callable] = None,
        setup_config: Optional[dict] = None,
    ):
        """Forward all audio and JSON in order, only after the SDK handshake succeeds."""
        # Bound the backlog if the browser connection is slower than the model.
        responses = asyncio.Queue(maxsize=32)

        async def run_worker(worker, *args):
            try:
                await worker(*args)
            except Exception as exc:
                # A failed sender must wake the consumer even when the tutor is silent.
                await responses.put(exc)

        try:
            config = _live_config(setup_config or {})
            with self._create_client() as client:
                async with client.aio, client.aio.live.connect(model=self.model, config=config) as session:
                    yield {"setupComplete": True}
                    audio_mime = f"audio/pcm;rate={self.input_sample_rate}"
                    tasks = [
                        asyncio.create_task(run_worker(_send_input, session, audio_input_queue, "audio", audio_mime)),
                        asyncio.create_task(run_worker(_send_input, session, video_input_queue, "video", "image/jpeg")),
                        asyncio.create_task(run_worker(_send_input, session, text_input_queue, "text")),
                        asyncio.create_task(run_worker(_receive, session, responses)),
                    ]
                    try:
                        while True:
                            response = await responses.get()
                            if response is None:
                                return
                            if isinstance(response, Exception):
                                raise response
                            async for event in self._events(
                                session, response, audio_output_callback, audio_interrupt_callback
                            ):
                                yield event
                    finally:
                        for task in tasks:
                            task.cancel()
                        await asyncio.gather(*tasks, return_exceptions=True)
        except Exception as exc:
            # SDK exception text may contain speech, credentials or session details.
            logger.warning("Gemini Live session failed (%s)", type(exc).__name__)
            raise RuntimeError("Gemini Live session failed") from None
