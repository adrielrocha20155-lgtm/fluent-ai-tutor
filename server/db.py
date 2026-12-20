import json
import os
import sqlite3
from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterator, List, Optional

DB_PATH = os.getenv("LEARNING_DB_PATH", os.path.join("data", "learning.db"))


def _database_url() -> str:
    return os.getenv("DATABASE_URL", "").strip()


def _is_postgres() -> bool:
    url = _database_url().lower()
    return url.startswith("postgres://") or url.startswith("postgresql://")


class _PgCursorWrapper:
    """Adapter around psycopg cursor providing sqlite3-compatible lastrowid/rowcount."""

    def __init__(self, cur: Any, lastrowid: Optional[int] = None) -> None:
        self._cur = cur
        self.lastrowid = lastrowid
        self.rowcount = getattr(cur, "rowcount", -1)

    def fetchone(self) -> Any:
        return self._cur.fetchone()

    def fetchall(self) -> List[Any]:
        return self._cur.fetchall()

    def __iter__(self) -> Iterator[Any]:
        return iter(self._cur)


class _PgConnWrapper:
    """Adapter around psycopg connection translating '?' placeholders to '%s'."""

    def __init__(self, conn: Any) -> None:
        self._conn = conn

    def execute(self, query: str, params: tuple | list = ()) -> _PgCursorWrapper:
        sql = query.replace("?", "%s")
        upper = sql.lstrip().upper()
        need_id = (
            upper.startswith("INSERT INTO USERS")
            or upper.startswith("INSERT INTO LESSON_LOGS")
            or upper.startswith("INSERT INTO FLASHCARDS")
        ) and "RETURNING" not in upper
        if need_id:
            sql = sql.rstrip().rstrip(";") + " RETURNING id"
        cur = self._conn.execute(sql, tuple(params) if params else ())
        lastrowid = None
        if need_id:
            row = cur.fetchone()
            if row:
                lastrowid = row["id"]
        return _PgCursorWrapper(cur, lastrowid=lastrowid)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


def _get_connection() -> Any:
    if _is_postgres():
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(_database_url(), row_factory=dict_row)
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


_pg_initialized = False


@contextmanager
def _transaction(*, write: bool = False) -> Iterator[Any]:
    """Use a consistent snapshot, reserving the writer before read/modify/write."""
    global _pg_initialized
    if _is_postgres():
        if not _pg_initialized:
            init_db()
        conn = _get_connection()
        try:
            wrapper = _PgConnWrapper(conn)
            yield wrapper
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    with closing(_get_connection()) as conn, conn:
        if conn.execute("PRAGMA user_version").fetchone()[0] == 0:
            init_db()
        conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield conn


def _ensure_user_profile(conn: Any, user_id: int) -> None:
    now = datetime.now(timezone.utc).isoformat()
    if _is_postgres():
        conn.execute(
            """
            INSERT INTO user_profile (id, current_level, estimated_level, estimated_subscore, level_reasoning, native_language, updated_at)
            VALUES (?, 'A2', 'A2', 25, '', 'Portuguese', ?)
            ON CONFLICT (id) DO NOTHING
            """,
            (user_id, now),
        )
    else:
        conn.execute(
            """
            INSERT OR IGNORE INTO user_profile (id, current_level, estimated_level, estimated_subscore, level_reasoning, native_language, updated_at)
            VALUES (?, 'A2', 'A2', 25, '', 'Portuguese', ?)
            """,
            (user_id, now),
        )


def init_db() -> None:
    """Create database tables and migrate missing columns if needed (SQLite & PostgreSQL)."""
    global _pg_initialized
    if _is_postgres():
        conn = _get_connection()
        try:
            w = _PgConnWrapper(conn)
            w.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id SERIAL PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            w.execute(
                """
                CREATE TABLE IF NOT EXISTS user_profile (
                    id INTEGER PRIMARY KEY,
                    current_level TEXT NOT NULL DEFAULT 'A2',
                    estimated_level TEXT NOT NULL DEFAULT 'A2',
                    estimated_subscore INTEGER NOT NULL DEFAULT 25,
                    level_reasoning TEXT NOT NULL DEFAULT '',
                    native_language TEXT NOT NULL DEFAULT 'Portuguese',
                    updated_at TEXT NOT NULL
                )
                """
            )
            _ensure_user_profile(w, 1)
            w.execute(
                """
                CREATE TABLE IF NOT EXISTS lesson_logs (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    session_id TEXT,
                    created_at TEXT NOT NULL,
                    lesson_id TEXT NOT NULL,
                    level TEXT NOT NULL,
                    title TEXT NOT NULL,
                    topic TEXT DEFAULT '',
                    grammar_focus TEXT DEFAULT '',
                    mode TEXT DEFAULT 'preply_tutor',
                    score INTEGER NOT NULL,
                    estimated_cefr TEXT DEFAULT '',
                    cefr_score_0_100 INTEGER DEFAULT 0,
                    level_reasoning TEXT DEFAULT '',
                    went_well TEXT NOT NULL,
                    needs_work TEXT NOT NULL,
                    weak_areas TEXT NOT NULL,
                    homework TEXT DEFAULT '',
                    summary_note TEXT DEFAULT '',
                    transcript_summary TEXT DEFAULT '',
                    duration_seconds INTEGER DEFAULT 0,
                    caf_complexity INTEGER DEFAULT 0,
                    caf_accuracy INTEGER DEFAULT 0,
                    caf_fluency INTEGER DEFAULT 0,
                    pragmatics_note TEXT DEFAULT ''
                )
                """
            )
            w.execute("ALTER TABLE lesson_logs ADD COLUMN IF NOT EXISTS user_id INTEGER NOT NULL DEFAULT 1")
            w.execute("ALTER TABLE lesson_logs ADD COLUMN IF NOT EXISTS caf_complexity INTEGER DEFAULT 0")
            w.execute("ALTER TABLE lesson_logs ADD COLUMN IF NOT EXISTS caf_accuracy INTEGER DEFAULT 0")
            w.execute("ALTER TABLE lesson_logs ADD COLUMN IF NOT EXISTS caf_fluency INTEGER DEFAULT 0")
            w.execute("ALTER TABLE lesson_logs ADD COLUMN IF NOT EXISTS pragmatics_note TEXT DEFAULT ''")
            w.execute("CREATE UNIQUE INDEX IF NOT EXISTS lesson_session ON lesson_logs(session_id)")
            w.execute("CREATE INDEX IF NOT EXISTS lesson_logs_user ON lesson_logs(user_id)")
            w.execute(
                """
                CREATE TABLE IF NOT EXISTS flashcards (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    source_lesson_id TEXT DEFAULT '',
                    weak_area TEXT DEFAULT 'general',
                    category TEXT DEFAULT 'Grammar',
                    front TEXT NOT NULL,
                    back_answer TEXT NOT NULL,
                    back_explanation TEXT DEFAULT '',
                    repetitions INTEGER NOT NULL DEFAULT 0,
                    interval_days INTEGER NOT NULL DEFAULT 0,
                    ease_factor DOUBLE PRECISION NOT NULL DEFAULT 2.5,
                    next_review_at TEXT NOT NULL,
                    last_reviewed_at TEXT DEFAULT ''
                )
                """
            )
            w.execute("ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS user_id INTEGER NOT NULL DEFAULT 1")
            w.execute("CREATE INDEX IF NOT EXISTS flashcards_due ON flashcards(user_id, next_review_at)")
            conn.commit()
            _pg_initialized = True
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    with closing(_get_connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS user_profile (
                id INTEGER PRIMARY KEY,
                current_level TEXT NOT NULL DEFAULT 'A2',
                estimated_level TEXT NOT NULL DEFAULT 'A2',
                estimated_subscore INTEGER NOT NULL DEFAULT 25,
                level_reasoning TEXT NOT NULL DEFAULT '',
                native_language TEXT NOT NULL DEFAULT 'Portuguese',
                updated_at TEXT NOT NULL
            )
            """
        )
        profile_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(user_profile)").fetchall()
        }
        if "estimated_level" not in profile_cols:
            conn.execute("ALTER TABLE user_profile ADD COLUMN estimated_level TEXT NOT NULL DEFAULT 'A2'")
        if "estimated_subscore" not in profile_cols:
            conn.execute("ALTER TABLE user_profile ADD COLUMN estimated_subscore INTEGER NOT NULL DEFAULT 25")
        if "level_reasoning" not in profile_cols:
            conn.execute("ALTER TABLE user_profile ADD COLUMN level_reasoning TEXT NOT NULL DEFAULT ''")

        _ensure_user_profile(conn, 1)

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS lesson_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL DEFAULT 1,
                session_id TEXT,
                created_at TEXT NOT NULL,
                lesson_id TEXT NOT NULL,
                level TEXT NOT NULL,
                title TEXT NOT NULL,
                topic TEXT DEFAULT '',
                grammar_focus TEXT DEFAULT '',
                mode TEXT DEFAULT 'preply_tutor',
                score INTEGER NOT NULL,
                estimated_cefr TEXT DEFAULT '',
                cefr_score_0_100 INTEGER DEFAULT 0,
                level_reasoning TEXT DEFAULT '',
                went_well TEXT NOT NULL,
                needs_work TEXT NOT NULL,
                weak_areas TEXT NOT NULL,
                homework TEXT DEFAULT '',
                summary_note TEXT DEFAULT '',
                transcript_summary TEXT DEFAULT '',
                duration_seconds INTEGER DEFAULT 0,
                caf_complexity INTEGER DEFAULT 0,
                caf_accuracy INTEGER DEFAULT 0,
                caf_fluency INTEGER DEFAULT 0,
                pragmatics_note TEXT DEFAULT ''
            )
            """
        )
        existing_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(lesson_logs)").fetchall()
        }
        if "user_id" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1")
        if "session_id" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN session_id TEXT")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS lesson_session ON lesson_logs(session_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS lesson_logs_user ON lesson_logs(user_id)")
        if "homework" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN homework TEXT DEFAULT ''")
        if "transcript_summary" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN transcript_summary TEXT DEFAULT ''")
        if "estimated_cefr" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN estimated_cefr TEXT DEFAULT ''")
        if "cefr_score_0_100" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN cefr_score_0_100 INTEGER DEFAULT 0")
        if "level_reasoning" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN level_reasoning TEXT DEFAULT ''")
        if "caf_complexity" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN caf_complexity INTEGER DEFAULT 0")
        if "caf_accuracy" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN caf_accuracy INTEGER DEFAULT 0")
        if "caf_fluency" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN caf_fluency INTEGER DEFAULT 0")
        if "pragmatics_note" not in existing_cols:
            conn.execute("ALTER TABLE lesson_logs ADD COLUMN pragmatics_note TEXT DEFAULT ''")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS flashcards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                source_lesson_id TEXT DEFAULT '',
                weak_area TEXT DEFAULT 'general',
                category TEXT DEFAULT 'Grammar',
                front TEXT NOT NULL,
                back_answer TEXT NOT NULL,
                back_explanation TEXT DEFAULT '',
                repetitions INTEGER NOT NULL DEFAULT 0,
                interval_days INTEGER NOT NULL DEFAULT 0,
                ease_factor REAL NOT NULL DEFAULT 2.5,
                next_review_at TEXT NOT NULL,
                last_reviewed_at TEXT DEFAULT ''
            )
            """
        )
        fc_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(flashcards)").fetchall()
        }
        if "user_id" not in fc_cols:
            conn.execute("ALTER TABLE flashcards ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1")
        conn.execute("CREATE INDEX IF NOT EXISTS flashcards_due ON flashcards(user_id, next_review_at)")
        if conn.execute("PRAGMA user_version").fetchone()[0] == 0:
            conn.execute("PRAGMA user_version = 1")


def create_user(email: str, display_name: str, password_hash: str) -> Dict[str, Any]:
    """Create a new user account and initialize its isolated CEFR profile."""
    clean_email = email.strip().lower()
    clean_name = display_name.strip() or clean_email.split("@")[0]
    created_at = datetime.now(timezone.utc).isoformat()
    with _transaction(write=True) as conn:
        existing = conn.execute("SELECT id FROM users WHERE email = ?", (clean_email,)).fetchone()
        if existing:
            raise ValueError("Email already registered")
        cursor = conn.execute(
            """
            INSERT INTO users (email, display_name, password_hash, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (clean_email, clean_name, password_hash, created_at),
        )
        user_id = int(cursor.lastrowid)
        _ensure_user_profile(conn, user_id)
        return {
            "id": user_id,
            "email": clean_email,
            "display_name": clean_name,
            "created_at": created_at,
        }


def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    clean_email = email.strip().lower()
    with _transaction() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (clean_email,)).fetchone()
    return dict(row) if row else None


def get_user_by_id(user_id: int) -> Optional[Dict[str, Any]]:
    with _transaction() as conn:
        row = conn.execute(
            "SELECT id, email, display_name, created_at FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    return dict(row) if row else None


def count_daily_lessons(user_id: int) -> int:
    """Count lessons logged today (UTC) for daily quota enforcement."""
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    with _transaction() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM lesson_logs WHERE user_id = ? AND created_at >= ?",
            (user_id, today_start),
        ).fetchone()
    return int(row["cnt"]) if row else 0


def _normalize_areas(areas: List[str]) -> List[str]:
    return list(dict.fromkeys(
        "-".join(area.lower().split()) for area in areas if isinstance(area, str) and area.strip()
    ))


def _clamp_caf(value: Any) -> int:
    """Clamp a CAF metric score to the 0..100 integer range, defaulting to 0."""
    if value is None or value == "":
        return 0
    try:
        return max(0, min(100, int(value)))
    except (TypeError, ValueError):
        return 0


def log_lesson(
    lesson_id: str,
    level: str,
    title: str,
    score: int,
    went_well: List[str],
    needs_work: List[Any],
    weak_areas: List[str],
    topic: str = "",
    grammar_focus: str = "",
    mode: str = "preply_tutor",
    homework: str = "",
    summary_note: str = "",
    transcript_summary: str = "",
    duration_seconds: int = 0,
    estimated_cefr: str = "",
    cefr_score_0_100: int = 0,
    level_reasoning: str = "",
    session_id: str | None = None,
    caf_complexity: int = 0,
    caf_accuracy: int = 0,
    caf_fluency: int = 0,
    pragmatics_note: str = "",
    user_id: int = 1,
) -> Dict[str, Any]:
    """Persist a completed lesson feedback log and update AI-estimated CEFR level."""
    created_at = datetime.now(timezone.utc).isoformat()
    normalized_areas = _normalize_areas(weak_areas)
    session_id = (session_id or "").strip() or None
    c_val = _clamp_caf(caf_complexity)
    a_val = _clamp_caf(caf_accuracy)
    f_val = _clamp_caf(caf_fluency)
    prag_note = (pragmatics_note or "").strip() if isinstance(pragmatics_note, str) else ""

    with _transaction(write=True) as conn:
        _ensure_user_profile(conn, user_id)
        if session_id:
            previous = conn.execute(
                "SELECT * FROM lesson_logs WHERE session_id = ? AND user_id = ?", (session_id, user_id)
            ).fetchone()
            if previous:
                return {**_row_to_dict(previous), "replayed": True}
        cursor = conn.execute(
            """
            INSERT INTO lesson_logs (
                user_id, created_at, lesson_id, level, title, topic, grammar_focus,
                mode, score, estimated_cefr, cefr_score_0_100, level_reasoning,
                went_well, needs_work, weak_areas,
                homework, summary_note, transcript_summary, duration_seconds, session_id,
                caf_complexity, caf_accuracy, caf_fluency, pragmatics_note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                created_at,
                lesson_id,
                level,
                title,
                topic,
                grammar_focus,
                mode,
                int(score),
                estimated_cefr,
                int(cefr_score_0_100 or 0),
                level_reasoning,
                json.dumps(went_well, ensure_ascii=False),
                json.dumps(needs_work, ensure_ascii=False),
                json.dumps(normalized_areas, ensure_ascii=False),
                homework,
                summary_note,
                transcript_summary,
                int(duration_seconds or 0),
                session_id,
                c_val,
                a_val,
                f_val,
                prag_note,
            ),
        )
        if estimated_cefr:
            conn.execute(
                """
                UPDATE user_profile
                SET estimated_level = ?, estimated_subscore = ?, level_reasoning = ?, updated_at = ?
                WHERE id = ?
                """,
                (estimated_cefr, int(cefr_score_0_100 or 0), level_reasoning, created_at, user_id),
            )
        saved = conn.execute("SELECT * FROM lesson_logs WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return _row_to_dict(saved)


def update_lesson_evaluation(
    row_id: int,
    score: int,
    went_well: List[str],
    needs_work: List[Any],
    weak_areas: List[str],
    homework: str,
    summary_note: str,
    estimated_cefr: str,
    cefr_score_0_100: int,
    level_reasoning: str,
    user_id: int = 1,
) -> None:
    """Update an existing lesson log with refined AI evaluation."""
    normalized_areas = _normalize_areas(weak_areas)
    now = datetime.now(timezone.utc).isoformat()
    with _transaction(write=True) as conn:
        cursor = conn.execute(
            """
            UPDATE lesson_logs
            SET score = ?, went_well = ?, needs_work = ?, weak_areas = ?,
                homework = ?, summary_note = ?, estimated_cefr = ?,
                cefr_score_0_100 = ?, level_reasoning = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                int(score),
                json.dumps(went_well, ensure_ascii=False),
                json.dumps(needs_work, ensure_ascii=False),
                json.dumps(normalized_areas, ensure_ascii=False),
                homework,
                summary_note,
                estimated_cefr,
                int(cefr_score_0_100 or 0),
                level_reasoning,
                row_id,
                user_id,
            ),
        )
        if cursor.rowcount and estimated_cefr:
            conn.execute(
                """
                UPDATE user_profile
                SET estimated_level = ?, estimated_subscore = ?, level_reasoning = ?, updated_at = ?
                WHERE id = ? AND NOT EXISTS (
                    SELECT 1 FROM lesson_logs WHERE user_id = ? AND id > ? AND estimated_cefr <> ''
                )
                """,
                (estimated_cefr, int(cefr_score_0_100 or 0), level_reasoning, now, user_id, user_id, row_id),
            )


def _read_list(value: str) -> list:
    try:
        parsed = json.loads(value or "[]")
    except (ValueError, TypeError):
        return []
    return parsed if isinstance(parsed, list) else []


def _row_to_dict(row: Any) -> Dict[str, Any]:
    keys = row.keys()
    return {
        "id": row["id"],
        "user_id": row["user_id"] if "user_id" in keys else 1,
        "created_at": row["created_at"],
        "lesson_id": row["lesson_id"],
        "level": row["level"],
        "title": row["title"],
        "topic": row["topic"],
        "grammar_focus": row["grammar_focus"],
        "mode": row["mode"],
        "score": row["score"],
        "estimated_cefr": row["estimated_cefr"] if "estimated_cefr" in keys else "",
        "cefr_score_0_100": row["cefr_score_0_100"] if "cefr_score_0_100" in keys else 0,
        "level_reasoning": row["level_reasoning"] if "level_reasoning" in keys else "",
        "went_well": _read_list(row["went_well"]),
        "needs_work": _read_list(row["needs_work"]),
        "weak_areas": _normalize_areas(_read_list(row["weak_areas"])),
        "homework": row["homework"] or "",
        "summary_note": row["summary_note"] or "",
        "transcript_summary": row["transcript_summary"] or "",
        "duration_seconds": row["duration_seconds"] or 0,
        "caf_complexity": row["caf_complexity"] if "caf_complexity" in keys and row["caf_complexity"] is not None else 0,
        "caf_accuracy": row["caf_accuracy"] if "caf_accuracy" in keys and row["caf_accuracy"] is not None else 0,
        "caf_fluency": row["caf_fluency"] if "caf_fluency" in keys and row["caf_fluency"] is not None else 0,
        "pragmatics_note": (row["pragmatics_note"] or "") if "pragmatics_note" in keys else "",
    }


def get_session_report(session_id: str, user_id: int = 1) -> Dict[str, Any] | None:
    """Avoid a second AI request when retrying a completed session."""
    with _transaction() as conn:
        row = conn.execute(
            "SELECT * FROM lesson_logs WHERE session_id = ? AND user_id = ?",
            (session_id.strip(), user_id),
        ).fetchone()
    return _row_to_dict(row) if row else None


def get_lesson_history(limit: int = 50, user_id: int = 1) -> List[Dict[str, Any]]:
    """Return recent lesson logs ordered newest first."""
    with _transaction() as conn:
        rows = conn.execute(
            "SELECT * FROM lesson_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def set_current_level(level: str, user_id: int = 1) -> None:
    """Update user's selected CEFR level."""
    with _transaction(write=True) as conn:
        _ensure_user_profile(conn, user_id)
        conn.execute(
            "UPDATE user_profile SET current_level = ?, updated_at = ? WHERE id = ?",
            (level, datetime.now(timezone.utc).isoformat(), user_id),
        )


def _format_needs_work_item(item: Any) -> str:
    if isinstance(item, dict):
        cat = item.get("category", "General")
        quote = item.get("quote", "")
        corr = item.get("correction", "")
        if quote and corr:
            return f"[{cat}] \"{quote}\" -> \"{corr}\""
        return corr or quote or str(item)
    return str(item)


def get_learning_profile(user_id: int = 1) -> Dict[str, Any]:
    """Aggregate student progress, AI-estimated CEFR level, and recurring difficulties."""
    with _transaction(write=_is_postgres()) as conn:
        _ensure_user_profile(conn, user_id)
        profile_row = conn.execute(
            "SELECT current_level, estimated_level, estimated_subscore, level_reasoning, native_language FROM user_profile WHERE id = ?",
            (user_id,),
        ).fetchone()
        counts = conn.execute(
            "SELECT level, COUNT(*) AS n, SUM(score) AS points FROM lesson_logs WHERE user_id = ? GROUP BY level",
            (user_id,),
        ).fetchall()
        completed_ids = [
            row["lesson_id"] for row in conn.execute(
                "SELECT DISTINCT lesson_id FROM lesson_logs WHERE user_id = ? ORDER BY lesson_id",
                (user_id,),
            )
        ]
        history = conn.execute(
            """
            SELECT weak_areas, went_well, needs_work, homework,
                   caf_complexity, caf_accuracy, caf_fluency
            FROM lesson_logs
            WHERE user_id = ?
            ORDER BY id DESC LIMIT 100
            """,
            (user_id,),
        ).fetchall()
    current_level = profile_row["current_level"] if profile_row else "A2"
    estimated_level = profile_row["estimated_level"] if profile_row else "A2"
    estimated_subscore = profile_row["estimated_subscore"] if profile_row else 25
    level_reasoning = profile_row["level_reasoning"] if profile_row else ""

    weak_counter: Counter = Counter()
    recent_needs_work: List[str] = []
    detailed_mistakes: List[Dict[str, Any]] = []
    recent_went_well: List[str] = []
    recent_homework = (history[0]["homework"] or "") if history else ""
    caf_sessions: List[Dict[str, int]] = []

    for idx, entry in enumerate(history):
        weak_counter.update(_normalize_areas(_read_list(entry["weak_areas"])))
        c_score = _clamp_caf(entry["caf_complexity"])
        a_score = _clamp_caf(entry["caf_accuracy"])
        f_score = _clamp_caf(entry["caf_fluency"])
        if c_score > 0 or a_score > 0 or f_score > 0:
            caf_sessions.append({
                "complexity": c_score,
                "accuracy": a_score,
                "fluency": f_score,
            })
        if idx < 5:
            for nw in _read_list(entry["needs_work"])[:3]:
                recent_needs_work.append(_format_needs_work_item(nw))
                if isinstance(nw, dict):
                    detailed_mistakes.append(nw)
            for ww in _read_list(entry["went_well"])[:2]:
                recent_went_well.append(str(ww))

    if caf_sessions:
        n_caf = len(caf_sessions)
        caf_averages = {
            "complexity": round(sum(s["complexity"] for s in caf_sessions) / n_caf),
            "accuracy": round(sum(s["accuracy"] for s in caf_sessions) / n_caf),
            "fluency": round(sum(s["fluency"] for s in caf_sessions) / n_caf),
        }
        caf_latest = caf_sessions[0]
    else:
        caf_averages = {"complexity": 0, "accuracy": 0, "fluency": 0}
        caf_latest = {"complexity": 0, "accuracy": 0, "fluency": 0}

    total_lessons = sum(row["n"] for row in counts)
    total_points = sum(row["points"] for row in counts)
    level_stats = {
        row["level"]: {
            "count": row["n"],
            "avg_score": round(row["points"] / row["n"], 2),
        }
        for row in counts
    }

    top_weak_areas = [
        {"area": area, "count": count}
        for area, count in weak_counter.most_common(8)
    ]

    return {
        "current_level": current_level,
        "estimated_level": estimated_level,
        "estimated_subscore": estimated_subscore,
        "level_reasoning": level_reasoning,
        "total_lessons": total_lessons,
        "completed_lesson_ids": completed_ids,
        "average_score": round(total_points / total_lessons, 2) if total_lessons else 0,
        "level_stats": level_stats,
        "top_weak_areas": top_weak_areas,
        "recent_needs_work": recent_needs_work[:6],
        "detailed_mistakes": detailed_mistakes[:6],
        "recent_went_well": recent_went_well[:4],
        "recent_homework": recent_homework,
        "caf_averages": caf_averages,
        "caf_latest": caf_latest,
    }


def get_all_mistakes_and_weak_areas(limit_lessons: int = 50, user_id: int = 1) -> Dict[str, Any]:
    """Collect all mistakes, weak areas, and transcript excerpts across all logged lessons."""
    history = get_lesson_history(limit=limit_lessons, user_id=user_id)
    all_mistakes: List[Any] = []
    all_weak_areas: List[str] = []
    transcript_excerpts: List[str] = []

    for entry in history:
        for nw in entry.get("needs_work", []):
            all_mistakes.append(nw)
        for wa in entry.get("weak_areas", []):
            if wa not in all_weak_areas:
                all_weak_areas.append(wa)
        if entry.get("transcript_summary"):
            transcript_excerpts.append(
                f"[{entry.get('level', '')} - {entry.get('title', '')}]: {entry['transcript_summary'][:500]}"
            )

    return {
        "mistakes": all_mistakes,
        "weak_areas": all_weak_areas,
        "transcript_excerpts": transcript_excerpts[:6],
    }


def _card_text(value: Any, default: str = "") -> str:
    return (value.strip() or default) if isinstance(value, str) else default


def _card_key(text: str) -> str:
    return " ".join(text.casefold().split())


def add_flashcards(cards: List[Dict[str, Any]], source_lesson_id: str = "", user_id: int = 1) -> List[Dict[str, Any]]:
    """Insert new AI-generated flashcards for a user, avoiding duplicates."""
    now = datetime.now(timezone.utc).isoformat()
    inserted = []

    with _transaction(write=True) as conn:
        rows = conn.execute(
            "SELECT front, back_answer FROM flashcards WHERE user_id = ?", (user_id,)
        ).fetchall()
        existing_fronts = {_card_key(row["front"]) for row in rows}
        existing_answers = {_card_key(row["back_answer"]) for row in rows}
        for c in cards:
            if not isinstance(c, dict):
                continue
            front = _card_text(c.get("front"))
            back_answer = _card_text(c.get("back_answer"))
            front_key, answer_key = _card_key(front), _card_key(back_answer)
            if not front or not back_answer or front_key in existing_fronts or answer_key in existing_answers:
                continue
            existing_fronts.add(front_key)
            existing_answers.add(answer_key)
            weak_area = _card_text(c.get("weak_area"), "general").lower().replace(" ", "-")
            category = _card_text(c.get("category"), "Grammar")
            back_explanation = _card_text(c.get("back_explanation"))
            cursor = conn.execute(
                """
                INSERT INTO flashcards (
                    user_id, created_at, source_lesson_id, weak_area, category,
                    front, back_answer, back_explanation,
                    repetitions, interval_days, ease_factor, next_review_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 2.5, ?)
                """,
                (user_id, now, source_lesson_id, weak_area, category, front, back_answer, back_explanation, now),
            )
            inserted.append({
                "id": cursor.lastrowid,
                "front": front,
                "back_answer": back_answer,
                "back_explanation": back_explanation,
                "weak_area": weak_area,
                "category": category,
            })
    return inserted


def _review_intervals(row: Any) -> Dict[str, int]:
    if row["repetitions"] == 0:
        days = {"hard": 1, "good": 1, "easy": 4}
    elif row["repetitions"] == 1:
        days = {"hard": 3, "good": 6, "easy": 6}
    else:
        base = row["interval_days"] * row["ease_factor"]
        days = {
            rating: max(1, round(base * multiplier))
            for rating, multiplier in (("hard", 0.8), ("good", 1.0), ("easy", 1.3))
        }
    return {"again": 60, **{rating: interval * 86400 for rating, interval in days.items()}}


def _interleave_cards(cards: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Deterministically reorder due cards to alternate weak_area and category consecutively."""
    if len(cards) <= 2:
        return list(cards)

    remaining = list(cards)
    interleaved: List[Dict[str, Any]] = [remaining.pop(0)]

    while remaining:
        prev = interleaved[-1]
        prev_area = str(prev.get("weak_area") or "").casefold()
        prev_cat = str(prev.get("category") or "").casefold()

        chosen_idx = 0
        best_tier = 0
        for idx, candidate in enumerate(remaining):
            area = str(candidate.get("weak_area") or "").casefold()
            cat = str(candidate.get("category") or "").casefold()
            diff_area = area != prev_area
            diff_cat = cat != prev_cat
            if diff_area and diff_cat:
                chosen_idx = idx
                break
            tier = 2 if diff_area else (1 if diff_cat else 0)
            if tier > best_tier:
                best_tier = tier
                chosen_idx = idx

        interleaved.append(remaining.pop(chosen_idx))

    return interleaved


def get_due_flashcards(limit: int = 30, user_id: int = 1) -> Dict[str, Any]:
    """Return flashcards due for spaced-repetition review, interleaved by weak_area/category."""
    now = datetime.now(timezone.utc).isoformat()
    with _transaction() as conn:
        due_rows = conn.execute(
            """
            SELECT * FROM flashcards
            WHERE user_id = ? AND next_review_at <= ?
            ORDER BY next_review_at ASC, interval_days ASC, id ASC
            LIMIT ?
            """,
            (user_id, now, limit),
        ).fetchall()
        stats = conn.execute(
            """
            SELECT COUNT(*) AS total_cards,
                   COUNT(CASE WHEN next_review_at <= ? THEN 1 END) AS due_count,
                   COUNT(CASE WHEN interval_days >= 7 THEN 1 END) AS mastered_count,
                   MIN(CASE WHEN next_review_at > ? THEN next_review_at END) AS next_review_at
            FROM flashcards
            WHERE user_id = ?
            """,
            (now, now, user_id),
        ).fetchone()

    cards = [dict(row, review_intervals=_review_intervals(row)) for row in due_rows]
    return {
        **dict(stats),
        "due_cards": _interleave_cards(cards),
    }


def review_flashcard(card_id: int, rating: str, user_id: int = 1) -> Dict[str, Any]:
    """Apply Anki-style SM-2 spaced repetition update to a user's flashcard."""
    quality_map = {"again": 1, "hard": 3, "good": 4, "easy": 5}
    rating = rating.lower()
    if rating not in quality_map:
        raise ValueError("Unknown flashcard rating")
    q = quality_map[rating]

    with _transaction(write=True) as conn:
        now_dt = datetime.now(timezone.utc)
        row = conn.execute(
            "SELECT * FROM flashcards WHERE id = ? AND user_id = ?", (card_id, user_id)
        ).fetchone()
        if not row:
            return {"error": "Flashcard not found"}
        if row["next_review_at"] > now_dt.isoformat():
            return dict(row)

        delay = _review_intervals(row)[rating]
        next_dt = now_dt + timedelta(seconds=delay)
        interval = delay // 86400
        reps = 0 if q < 3 else row["repetitions"] + 1
        ef = row["ease_factor"]
        if q >= 3:
            ef = max(1.3, ef + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)))

        conn.execute(
            """
            UPDATE flashcards
            SET repetitions = ?, interval_days = ?, ease_factor = ?,
                next_review_at = ?, last_reviewed_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (reps, interval, round(ef, 2), next_dt.isoformat(), now_dt.isoformat(), card_id, user_id),
        )
        updated = dict(
            conn.execute("SELECT * FROM flashcards WHERE id = ? AND user_id = ?", (card_id, user_id)).fetchone()
        )

    return updated
