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

from contextlib import aclosing, asynccontextmanager
import base64
import asyncio
import io
import json
import os
import logging
import time
import uuid
import wave
from typing import Dict, Optional, List, Any, Literal

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request, Response, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from dotenv import load_dotenv

load_dotenv()

from server.auth import create_access_token, decode_access_token, hash_password, verify_password
from server.feedback import CARD_LIST, REPORT, CefrLevel, Correction, evaluation_prompt, generate_json
from server.recaptcha_validator import RecaptchaValidator
from server.gemini_live import GeminiLive
from server.fingerprint import generate_fingerprint
from server.simple_tracker import simpletrack
from server.config_utils import get_project_id
from server.db import (
    init_db,
    create_user,
    get_user_by_email,
    get_user_by_id,
    count_daily_lessons,
    log_lesson,
    get_lesson_history,
    get_session_report,
    get_learning_profile,
    set_current_level,
    add_flashcards,
    get_due_flashcards,
    review_flashcard,
    get_all_mistakes_and_weak_areas,
)


# Rate Limiting
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

import redis

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


# Configuration
PROJECT_ID = get_project_id()
LOCATION = os.getenv("LOCATION", "us-central1")
MODEL = os.getenv("MODEL", "gemini-live-2.5-flash-native-audio")
# Use a generous timeout for 1-on-1 lessons (15 minutes)
SESSION_TIME_LIMIT = int(os.getenv("SESSION_TIME_LIMIT", "900"))
RECAPTCHA_SITE_KEY = os.getenv("RECAPTCHA_SITE_KEY")
RECAPTCHA_SCORE_THRESHOLD = float(os.getenv("RECAPTCHA_SCORE_THRESHOLD", "0.5"))
REDIS_URL = os.getenv("REDIS_URL")
GLOBAL_RATE_LIMIT = os.getenv("GLOBAL_RATE_LIMIT", "1000 per hour")
PER_USER_RATE_LIMIT = os.getenv("PER_USER_RATE_LIMIT", "2 per minute")
DEV_MODE = os.getenv("DEV_MODE", "true").lower() == "true"
INVITE_CODE = os.getenv("INVITE_CODE", "").strip()
DAILY_LESSON_LIMIT = int(os.getenv("DAILY_LESSON_LIMIT", "5"))
AUTH_COOKIE_NAME = "fluentia_token"

@asynccontextmanager
async def lifespan(app: FastAPI):
    await asyncio.to_thread(init_db)
    logger.info("Learning database initialized")
    if REDIS_URL and not DEV_MODE:
        try:
            with redis.from_url(REDIS_URL) as client:
                await asyncio.to_thread(client.ping)
        except redis.RedisError as exc:
            logger.warning("Redis connection failed (%s)", type(exc).__name__)
    yield


app = FastAPI(lifespan=lifespan)

# Initialize Recaptcha Validator
recaptcha_validator = RecaptchaValidator(
    project_id=PROJECT_ID,
    recaptcha_key=RECAPTCHA_SITE_KEY or "",
    score_threshold=RECAPTCHA_SCORE_THRESHOLD
)

def get_fingerprint_key(request: Request):
    return generate_fingerprint(request)

def get_global_key(request: Request):
    return "global"

# Initialize Rate Limiter
if DEV_MODE:
    logger.info("🔧 DEV_MODE enabled: Rate limiting disabled (using memory storage)")
    limiter = Limiter(key_func=get_global_key, enabled=False)
elif not REDIS_URL:
    logger.warning("⚠️ REDIS_URL not set: Using memory storage for rate limiting (not suitable for multi-instance)")
    limiter = Limiter(key_func=get_fingerprint_key)
else:
    limiter = Limiter(key_func=get_fingerprint_key, storage_uri=REDIS_URL)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# The frontend uses the same origin (Vite proxies /api and /ws in development).
# Mount assets and other static directories from dist
if os.path.exists("dist/assets"):
    app.mount("/assets", StaticFiles(directory="dist/assets"), name="assets")
if os.path.exists("dist/audio-processors"):
    app.mount("/audio-processors", StaticFiles(directory="dist/audio-processors"), name="audio-processors")
# In-memory storage for valid session tokens (Token -> Timestamp)
valid_tokens: Dict[str, float] = {}
TOKEN_EXPIRY_SECONDS = 30

# Bounded per-session PCM16 audio buffers so post-lesson evaluation hears original speech
session_audio_buffers: Dict[str, bytearray] = {}
MAX_AUDIO_BYTES_PER_SESSION = 16000 * 2 * 420  # 7 min of 16kHz mono PCM16 (~13.4 MB, safely < 20 MB base64)
MAX_AUDIO_SESSIONS = 10


def _pcm16_to_wav(pcm_bytes: bytes, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()

def cleanup_tokens():
    """Remove expired tokens."""
    current_time = time.time()
    expired = [token for token, ts in valid_tokens.items() if current_time - ts > TOKEN_EXPIRY_SECONDS]
    for token in expired:
        del valid_tokens[token]

@app.get("/api/status")
async def get_status():
    """Returns the current configuration mode (Simple vs Production)."""
    missing = []
    if not RECAPTCHA_SITE_KEY:
        missing.append("recaptcha")
    if not REDIS_URL:
        missing.append("redis")

    mode = "simple" if missing else "production"

    return {
        "mode": mode,
        "missing": missing,
        "dev_mode": DEV_MODE,
        "auth_required": not DEV_MODE,
        "invite_required": bool(INVITE_CODE),
        "daily_lesson_limit": DAILY_LESSON_LIMIT,
        "recaptcha_site_key": RECAPTCHA_SITE_KEY if not DEV_MODE else None,
    }


class RegisterPayload(BaseModel):
    email: str = Field(min_length=3, max_length=160)
    password: str = Field(min_length=6, max_length=128)
    display_name: str = Field(default="", max_length=80)
    invite_code: str = Field(default="", max_length=64)


class LoginPayload(BaseModel):
    email: str = Field(min_length=3, max_length=160)
    password: str = Field(min_length=1, max_length=128)


def _extract_bearer_or_cookie(request: Request) -> Optional[str]:
    cookie_token = request.cookies.get(AUTH_COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return None


def _set_auth_cookie(response: Response, request: Request, token: str) -> None:
    is_https = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=30 * 24 * 3600,
        path="/",
    )


def require_user_id(request: Request) -> int:
    token = _extract_bearer_or_cookie(request)
    if token:
        claims = decode_access_token(token)
        if claims and claims.get("sub"):
            try:
                return int(claims["sub"])
            except (TypeError, ValueError):
                pass
    if not DEV_MODE:
        raise HTTPException(status_code=401, detail="Authentication required")
    return 1


@app.post("/api/users/register")
def api_register_user(payload: RegisterPayload, request: Request, response: Response):
    """Register a new user account (invite-gated when INVITE_CODE is configured)."""
    if INVITE_CODE and payload.invite_code.strip() != INVITE_CODE:
        raise HTTPException(status_code=403, detail="Código de convite inválido")
    if "@" not in payload.email:
        raise HTTPException(status_code=422, detail="Informe um e-mail válido")
    try:
        user = create_user(
            email=payload.email,
            display_name=payload.display_name,
            password_hash=hash_password(payload.password),
        )
    except ValueError:
        raise HTTPException(status_code=409, detail="Este e-mail já está cadastrado")
    token = create_access_token(user["id"], user["email"], user["display_name"])
    _set_auth_cookie(response, request, token)
    return {"user": user, "access_token": token}


@app.post("/api/users/login")
def api_login_user(payload: LoginPayload, request: Request, response: Response):
    """Authenticate an existing user without MFA and issue an HttpOnly session cookie."""
    user = get_user_by_email(payload.email)
    if not user or not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="E-mail ou senha inválidos")
    public_user = {
        "id": user["id"],
        "email": user["email"],
        "display_name": user["display_name"],
        "created_at": user["created_at"],
    }
    token = create_access_token(user["id"], user["email"], user["display_name"])
    _set_auth_cookie(response, request, token)
    return {"user": public_user, "access_token": token}


@app.post("/api/users/logout")
def api_logout_user(response: Response):
    response.delete_cookie(AUTH_COOKIE_NAME, path="/")
    return {"status": "ok"}


@app.get("/api/users/me")
def api_current_user(request: Request):
    token = _extract_bearer_or_cookie(request)
    if token:
        claims = decode_access_token(token)
        if claims and claims.get("sub"):
            user = get_user_by_id(int(claims["sub"]))
            if user:
                return {"user": user, "daily_lessons": count_daily_lessons(user["id"]), "daily_limit": DAILY_LESSON_LIMIT}
    if not DEV_MODE:
        raise HTTPException(status_code=401, detail="Authentication required")
    return {
        "user": {"id": 1, "email": "local@fluentia.dev", "display_name": "Local Student"},
        "daily_lessons": count_daily_lessons(1),
        "daily_limit": DAILY_LESSON_LIMIT,
        "dev_mode": True,
    }


class LessonPayload(BaseModel):
    lesson_id: str = Field(min_length=1, max_length=128)
    session_id: str | None = Field(default=None, min_length=1, max_length=128)
    level: CefrLevel | Literal["Free"]
    title: str = Field(min_length=1, max_length=500)
    topic: str = ""
    grammar_focus: str = ""
    mode: str = "preply_tutor"
    native_language: str = "Portuguese"
    duration_seconds: int = Field(default=0, ge=0)


class LessonLogPayload(LessonPayload):
    score: int = Field(ge=1, le=5)
    estimated_cefr: CefrLevel | Literal[""] = ""
    cefr_score_0_100: int = Field(default=0, ge=0, le=100)
    level_reasoning: str = ""
    caf_complexity: int = Field(default=0, ge=0, le=100)
    caf_accuracy: int = Field(default=0, ge=0, le=100)
    caf_fluency: int = Field(default=0, ge=0, le=100)
    went_well: list[str] = Field(default_factory=list)
    needs_work: list[Correction | str] = Field(default_factory=list)
    weak_areas: list[str] = Field(default_factory=list)
    pragmatics_note: str = ""
    homework: str = ""
    summary_note: str = ""
    transcript_summary: str = ""


class LevelUpdatePayload(BaseModel):
    level: CefrLevel


class FlashcardReviewPayload(BaseModel):
    rating: Literal["again", "hard", "good", "easy"]


class TranscriptLine(BaseModel):
    speaker: Literal["Student", "User", "Tutor"] = "Student"
    text: str = Field(max_length=20000)


class EvaluateTranscriptPayload(LessonPayload):
    transcript: list[TranscriptLine] = Field(default_factory=list, max_length=2000)


@app.get("/api/lessons/history")
def api_lesson_history(limit: int = Query(50, ge=1, le=200), user_id: int = Depends(require_user_id)):
    """Return past lesson feedback logs and aggregated learning profile."""
    return {
        "history": get_lesson_history(limit=limit, user_id=user_id),
        "profile": get_learning_profile(user_id=user_id),
    }


@app.get("/api/lessons/profile")
def api_lesson_profile(user_id: int = Depends(require_user_id)):
    """Return aggregated weakness profile for adaptive prompt injection."""
    return get_learning_profile(user_id=user_id)


@app.post("/api/lessons/profile/level")
def api_set_level(payload: LevelUpdatePayload, user_id: int = Depends(require_user_id)):
    """Update the student's current CEFR level."""
    set_current_level(payload.level, user_id=user_id)
    return {"status": "ok", "current_level": payload.level}


async def _generate_flashcards_from_mistakes(
    mistakes: List[Any],
    weak_areas: List[str],
    level: str = "A2",
    native_language: str = "Portuguese",
    source_lesson_id: str = "",
    transcript_excerpts: Optional[List[str]] = None,
    user_id: int = 1,
) -> List[Dict[str, Any]]:
    """Generate Anki-style active-recall flashcards from all mistakes/transcripts, avoiding existing cards."""
    if not mistakes and not weak_areas:
        return []

    with_existing = await asyncio.to_thread(get_due_flashcards, limit=30, user_id=user_id)
    existing_summary = [
        f"- {c['front']} => {c['back_answer']}"
        for c in with_existing.get("due_cards", [])[:30]
    ]
    existing_block = "\n".join(existing_summary) if existing_summary else "None yet."

    mistakes_text = json.dumps(mistakes, ensure_ascii=False)
    areas_text = ", ".join(weak_areas)
    excerpts_text = "\n".join(transcript_excerpts or [])

    prompt = f"""You are an expert Anki flashcard designer for an English learner (CEFR {level}, native language: {native_language}).
Create 4 to 5 NEW active-recall flashcards to test what they struggle with, drawing from ALL their recorded mistakes, weak areas, and transcript excerpts below.

All Recorded Mistakes: {mistakes_text}
Weak Areas: {areas_text}
Transcript Excerpts:
{excerpts_text}

ALREADY EXISTING FLASHCARDS (DO NOT DUPLICATE OR REPHRASE THESE):
{existing_block}

Rules:
- NEVER repeat or rephrase any of the existing flashcards above!
- Pick DIFFERENT mistakes from the list, OR create fresh new practice sentences/challenges targeting their weak areas (e.g., new sentences for prepositions, past simple, verb patterns, question formation).
- Each card's "front" MUST be an active-recall prompt in {native_language} or fill-in-the-blank in English.
- "back_answer": The exact natural English phrase/answer.
- "back_explanation": Concise 1-sentence explanation in {native_language}.
- "category": "Grammar", "Vocabulary/Phrasing", "Pronunciation/Fluency", or "Pragmatics/Register".
- "weak_area": short kebab-case tag.

Return a JSON array of objects with keys: "front", "back_answer", "back_explanation", "category", "weak_area"."""

    cards = await generate_json(prompt, CARD_LIST, PROJECT_ID, LOCATION, cards=True)
    cards_data = [card.model_dump() for card in cards[:5]] if cards else []
    if not cards_data:
        instruction = ("Corrija para o inglês natural" if "Portuguese" in native_language
                       else "Say this in natural English")
        for idx, m in enumerate(mistakes):
            if isinstance(m, dict) and m.get("quote") and m.get("correction"):
                cards_data.append({
                    "front": f"{instruction}: \"{m['quote']}\"",
                    "back_answer": m["correction"],
                    "back_explanation": m.get("explanation", ""),
                    "category": m.get("category", "Grammar"),
                    "weak_area": weak_areas[idx % len(weak_areas)] if weak_areas else "general",
                })

    return await asyncio.to_thread(add_flashcards, cards_data, source_lesson_id=source_lesson_id, user_id=user_id)


@app.get("/api/flashcards/due")
def api_get_due_flashcards(limit: int = Query(30, ge=1, le=200), user_id: int = Depends(require_user_id)):
    """Return due flashcards and spaced-repetition stats."""
    return get_due_flashcards(limit=limit, user_id=user_id)


@app.post("/api/flashcards/generate")
async def api_generate_flashcards(
    native_language: str = Query("Portuguese", max_length=48),
    user_id: int = Depends(require_user_id),
):
    """Generate NEW non-duplicate flashcards from all lesson mistakes and transcripts."""
    profile = await asyncio.to_thread(get_learning_profile, user_id=user_id)
    all_data = await asyncio.to_thread(get_all_mistakes_and_weak_areas, limit_lessons=50, user_id=user_id)
    created = await _generate_flashcards_from_mistakes(
        mistakes=all_data.get("mistakes", []),
        weak_areas=all_data.get("weak_areas", []),
        level=profile.get("estimated_level", "A2"),
        native_language=native_language,
        source_lesson_id="history-sync",
        transcript_excerpts=all_data.get("transcript_excerpts", []),
        user_id=user_id,
    )
    due_info = await asyncio.to_thread(get_due_flashcards, user_id=user_id)
    return {"status": "ok", "created_count": len(created), **due_info}


@app.post("/api/flashcards/{card_id}/review")
def api_review_flashcard(
    card_id: int,
    payload: FlashcardReviewPayload,
    user_id: int = Depends(require_user_id),
):
    """Record an Anki-style SM-2 review rating for a flashcard."""
    updated = review_flashcard(card_id, payload.rating, user_id=user_id)
    if "error" in updated:
        code = 404 if updated["error"] == "Flashcard not found" else 409
        raise HTTPException(status_code=code, detail=updated["error"])
    return {"status": "ok", "card": updated, **get_due_flashcards(user_id=user_id)}


async def _save_report(payload: LessonLogPayload, user_id: int = 1):
    record = await asyncio.to_thread(
        log_lesson, **payload.model_dump(exclude={"native_language"}), user_id=user_id
    )
    # The lesson is committed. An optional card failure must not trigger a second log.
    if not record.get("replayed") and (record["needs_work"] or record["weak_areas"]):
        try:
            await _generate_flashcards_from_mistakes(
                mistakes=record["needs_work"],
                weak_areas=record["weak_areas"],
                level=record["estimated_cefr"] or record["level"],
                native_language=payload.native_language,
                source_lesson_id=record["lesson_id"],
                user_id=user_id,
            )
        except Exception as exc:
            logger.warning("Saved lesson without new cards (%s)", type(exc).__name__)
    return {"status": "ok", "record": record, "profile": await asyncio.to_thread(get_learning_profile, user_id=user_id)}


@app.post("/api/lessons/log")
async def api_log_lesson(payload: LessonLogPayload, user_id: int = Depends(require_user_id)):
    """Save structured feedback supplied directly by the live tutor, verifying against original audio if available."""
    if payload.session_id and payload.session_id in session_audio_buffers:
        pcm = bytes(session_audio_buffers.pop(payload.session_id, b""))
        wav_bytes = await asyncio.to_thread(_pcm16_to_wav, pcm) if len(pcm) > 3200 else None
        if wav_bytes and payload.transcript_summary.strip():
            profile = await asyncio.to_thread(get_learning_profile, user_id=user_id)
            verified = await generate_json(
                evaluation_prompt(payload, profile, payload.transcript_summary, has_audio=True),
                REPORT,
                PROJECT_ID,
                LOCATION,
                audio_wav=wav_bytes,
            )
            if verified is not None:
                payload = LessonLogPayload(
                    **payload.model_dump(exclude=set(verified.model_dump().keys())),
                    **verified.model_dump(),
                )
    return await _save_report(payload, user_id=user_id)


@app.post("/api/lessons/evaluate")
async def api_evaluate_lesson(payload: EvaluateTranscriptPayload, user_id: int = Depends(require_user_id)):
    """Evaluate student speech. Empty sessions and unavailable models never change progress."""
    if payload.session_id:
        saved = await asyncio.to_thread(get_session_report, payload.session_id, user_id=user_id)
        if saved:
            return {"status": "ok", "record": {**saved, "replayed": True},
                    "profile": await asyncio.to_thread(get_learning_profile, user_id=user_id)}

    lines = [line for line in payload.transcript if line.text.strip()]
    if not any(line.speaker in {"Student", "User"} for line in lines):
        if payload.session_id:
            session_audio_buffers.pop(payload.session_id, None)
        return {"status": "incomplete"}

    transcript = "\n".join(f"{line.speaker}: {line.text.strip()}" for line in lines)
    if len(transcript) > 120_000:
        raise HTTPException(status_code=413, detail="Transcript too long")
    profile = await asyncio.to_thread(get_learning_profile, user_id=user_id)
    pcm = bytes(session_audio_buffers.get(payload.session_id) or b"") if payload.session_id else b""
    wav_bytes = await asyncio.to_thread(_pcm16_to_wav, pcm) if len(pcm) > 3200 else None
    report = await generate_json(
        evaluation_prompt(payload, profile, transcript, has_audio=bool(wav_bytes)),
        REPORT,
        PROJECT_ID,
        LOCATION,
        audio_wav=wav_bytes,
    )
    if report is None and wav_bytes is not None:
        # Fallback to text-only evaluation if audio payload fails
        report = await generate_json(
            evaluation_prompt(payload, profile, transcript, has_audio=False),
            REPORT,
            PROJECT_ID,
            LOCATION,
        )
    if report is None:
        raise HTTPException(status_code=503, detail="Evaluation temporarily unavailable")
    if payload.session_id:
        session_audio_buffers.pop(payload.session_id, None)

    return await _save_report(LessonLogPayload(
        **payload.model_dump(exclude={"transcript"}),
        **report.model_dump(),
        transcript_summary=transcript,
    ), user_id=user_id)


@app.get("/{full_path:path}")
@simpletrack("page_view")
async def serve_spa(full_path: str):
    dist_dir = os.path.realpath("dist")
    file_path = os.path.realpath(os.path.join(dist_dir, full_path))
    if full_path and file_path.startswith(dist_dir + os.sep) and os.path.isfile(file_path):
        return FileResponse(file_path)

    return FileResponse("dist/index.html")

@app.post("/api/auth")
@simpletrack("session_start")
@limiter.limit(GLOBAL_RATE_LIMIT, key_func=get_global_key)
@limiter.limit(PER_USER_RATE_LIMIT, key_func=get_fingerprint_key)
async def authenticate(request: Request, user_id: int = Depends(require_user_id)):
    """
    Validates user auth/daily quota (and ReCAPTCHA if configured) and issues a temporary WebSocket token.
    """
    try:
        if not DEV_MODE and DAILY_LESSON_LIMIT > 0:
            used_today = await asyncio.to_thread(count_daily_lessons, user_id)
            if used_today >= DAILY_LESSON_LIMIT:
                raise HTTPException(
                    status_code=429,
                    detail=f"Limite diário de {DAILY_LESSON_LIMIT} aulas atingido. Volte amanhã!",
                )

        data = await request.json()
        recaptcha_token = data.get("recaptcha_token")

        # Check if ReCAPTCHA is configured
        if RECAPTCHA_SITE_KEY and not DEV_MODE:
            if not recaptcha_token:
                raise HTTPException(status_code=400, detail="Missing ReCAPTCHA token")

            validation_result = await asyncio.to_thread(
                recaptcha_validator.validate_token, token=recaptcha_token, recaptcha_action="LOGIN"
            )

            if not validation_result['valid']:
                logger.warning(f"ReCAPTCHA failed: {validation_result.get('error')}")
                raise HTTPException(status_code=403, detail="ReCAPTCHA validation failed")

            if not validation_result['passes_threshold']:
                logger.warning(f"ReCAPTCHA score too low: {validation_result.get('score')}")
                raise HTTPException(status_code=403, detail="ReCAPTCHA score too low")

        session_token = str(uuid.uuid4())
        cleanup_tokens()
        valid_tokens[session_token] = time.time()

        return {"session_token": session_token, "session_time_limit": SESSION_TIME_LIMIT}

    except Exception as e:
        logger.error(f"Auth error: {e}")
        if isinstance(e, HTTPException):
            raise e
        raise HTTPException(status_code=500, detail="Internal server error")

@app.websocket("/ws")
async def websocket_endpoint(
    websocket: WebSocket,
    token: Optional[str] = None,
    session_id: Optional[str] = None,
):
    """
    WebSocket endpoint for Gemini Live.
    Requires a valid session token generated via /api/auth.
    """
    await websocket.accept()

    cleanup_tokens()
    if not token or valid_tokens.pop(token, None) is None:
        await websocket.close(code=4003, reason="Unauthorized")
        return

    try:
        message = await asyncio.wait_for(websocket.receive_text(), timeout=10)
        setup_config = json.loads(message)["setup"]
        if not isinstance(setup_config, dict):
            raise ValueError("Missing session configuration")
    except WebSocketDisconnect:
        return
    except (ValueError, TypeError, KeyError, asyncio.TimeoutError):
        await websocket.close(code=1008, reason="Invalid setup")
        return

    audio_input_queue = asyncio.Queue(maxsize=64)
    video_input_queue = asyncio.Queue(maxsize=3)
    text_input_queue = asyncio.Queue(maxsize=16)

    if session_id:
        while len(session_audio_buffers) >= MAX_AUDIO_SESSIONS and session_id not in session_audio_buffers:
            oldest_key = next(iter(session_audio_buffers))
            session_audio_buffers.pop(oldest_key, None)
        session_audio_buffers.setdefault(session_id, bytearray())

    async def receive_from_client():
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                return
            if message.get("bytes"):
                chunk = message["bytes"]
                if session_id and session_id in session_audio_buffers:
                    buf = session_audio_buffers[session_id]
                    buf.extend(chunk)
                    if len(buf) > MAX_AUDIO_BYTES_PER_SESSION:
                        del buf[: len(buf) - MAX_AUDIO_BYTES_PER_SESSION]
                await audio_input_queue.put(chunk)
            elif message.get("text"):
                try:
                    payload = json.loads(message["text"])
                except json.JSONDecodeError:
                    await text_input_queue.put(message["text"])
                    continue
                if not isinstance(payload, dict):
                    continue
                if payload.get("type") == "audio_stream_end":
                    # Queue the marker after all earlier PCM chunks.
                    await audio_input_queue.put(None)
                    continue
                if payload.get("type") == "image":
                    await video_input_queue.put(base64.b64decode(payload["data"], validate=True))
                # The SDK accepts plain text, not the browser's serialized envelope.
                for turn in payload.get("client_content", {}).get("turns", []):
                    for part in turn.get("parts", []):
                        text = part.get("text")
                        if isinstance(text, str) and text.strip():
                            await text_input_queue.put(text)

    async def run_session():
        gemini_client = GeminiLive(
            project_id=PROJECT_ID, location=LOCATION, model=MODEL, input_sample_rate=16000
        )
        events = gemini_client.start_session(
            audio_input_queue=audio_input_queue,
            video_input_queue=video_input_queue,
            text_input_queue=text_input_queue,
            audio_output_callback=websocket.send_bytes,
            setup_config=setup_config,
        )
        async with aclosing(events):
            async for event in events:
                if event:
                    await websocket.send_json(event)

    tasks = [asyncio.create_task(receive_from_client()), asyncio.create_task(run_session())]
    code, reason = 1000, ""
    try:
        done, _ = await asyncio.wait(
            tasks, timeout=SESSION_TIME_LIMIT, return_when=asyncio.FIRST_COMPLETED
        )
        if not done:
            reason = "Session time limit reached"
        for task in done:
            task.result()
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("Live session failed (%s)", type(exc).__name__)
        code, reason = 1011, "Live session unavailable"
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        try:
            await websocket.close(code=code, reason=reason)
        except (RuntimeError, WebSocketDisconnect):
            pass


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", 8080))
    uvicorn.run(app, host="0.0.0.0", port=port)
