"""Regression tests for lesson progress and scheduling, using disposable SQLite files."""
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from server import db


def log(**fields):
    defaults = dict(
        lesson_id="a2-1", level="A2", title="Yesterday", score=4,
        went_well=["Good pace"], needs_work=[], weak_areas=["Past simple", "past-simple"],
    )
    return db.log_lesson(**{**defaults, **fields})


class LearningDatabaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        database = patch.object(db, "DB_PATH", str(Path(directory.name) / "test.db"))
        database.start()
        self.addCleanup(database.stop)

    def test_legacy_migration_keeps_rows_and_is_repeatable(self):
        with closing(sqlite3.connect(db.DB_PATH)) as conn:
            conn.executescript("""
                CREATE TABLE user_profile (
                    id INTEGER PRIMARY KEY, current_level TEXT, native_language TEXT, updated_at TEXT
                );
                INSERT INTO user_profile VALUES (1, 'B2', 'Portuguese', '2025-01-01');
                CREATE TABLE lesson_logs (
                    id INTEGER PRIMARY KEY, created_at TEXT, lesson_id TEXT, level TEXT,
                    title TEXT, topic TEXT, grammar_focus TEXT, mode TEXT, score INTEGER,
                    went_well TEXT, needs_work TEXT, weak_areas TEXT, summary_note TEXT,
                    duration_seconds INTEGER
                );
                INSERT INTO lesson_logs VALUES (
                    1, '2025-01-01', 'a1-1', 'A1', 'Introduction', '', '', '', 3,
                    '["Ótimo"]', 'invalid JSON', '[{}, "Introductions"]', '', 90
                );
            """)
        db.init_db()
        db.init_db()
        profile = db.get_learning_profile()
        self.assertEqual(profile["current_level"], "B2")
        self.assertEqual(profile["recent_went_well"], ["Ótimo"])
        self.assertEqual(profile["recent_needs_work"], [])
        self.assertEqual(profile["top_weak_areas"], [{"area": "introductions", "count": 1}])
        log(session_id="new")
        self.assertEqual([item["id"] for item in db.get_lesson_history()], [2, 1])

    def test_totals_include_old_lessons_but_feedback_stays_recent(self):
        self.assertEqual(db.get_learning_profile()["average_score"], 0)
        log(lesson_id="a1-1", level="A1", score=1, weak_areas=["old"])
        for _ in range(100):
            log()
        profile = db.get_learning_profile()
        self.assertEqual(profile["total_lessons"], 101)
        self.assertEqual(profile["completed_lesson_ids"], ["a1-1", "a2-1"])
        self.assertEqual(profile["average_score"], round(401 / 101, 2))
        self.assertEqual(profile["level_stats"]["A1"], {"count": 1, "avg_score": 1})
        self.assertEqual(profile["top_weak_areas"], [{"area": "past-simple", "count": 100}])

    def test_concurrent_retries_record_one_session_and_keep_the_original_score(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            rows = list(pool.map(lambda _: log(session_id="one"), range(4)))
        self.assertEqual(sum("replayed" in row for row in rows), 3)
        self.assertEqual({row["id"] for row in rows}, {1})
        replay = log(session_id="one", score=1, estimated_cefr="C2", cefr_score_0_100=98)
        self.assertEqual(replay["score"], 4)
        self.assertEqual(db.get_learning_profile()["estimated_level"], "A2")
        log(session_id="two")
        log(session_id="")
        log()
        self.assertEqual(db.get_learning_profile()["total_lessons"], 4)

    def test_stale_evaluations_do_not_overwrite_newer_estimates(self):
        first = log()
        log(estimated_cefr="A1", cefr_score_0_100=0)
        for row_id in (first["id"], 999):
            db.update_lesson_evaluation(row_id, 5, [], [], [], "", "", "C1", 79, "Old")
        self.assertEqual(db.get_lesson_history()[1]["score"], 5)
        self.assertEqual(db.get_learning_profile()["estimated_subscore"], 0)

    def test_rollback_on_profile_failure(self):
        db.init_db()
        with closing(sqlite3.connect(db.DB_PATH)) as conn:
            conn.execute("""
                CREATE TRIGGER fail BEFORE UPDATE ON user_profile BEGIN
                    SELECT RAISE(ABORT, 'write failed');
                END
            """)
        with self.assertRaises(sqlite3.IntegrityError):
            log(estimated_cefr="B1", cefr_score_0_100=46)
        self.assertEqual(db.get_lesson_history(), [])

    def test_card_generation_skips_malformed_items_and_duplicates(self):
        cards = [
            None, {"front": "Missing answer"}, {"front": 42, "back_answer": "No"},
            {"front": " Eu fui ", "back_answer": "I went", "category": []},
            {"front": "EU  FUI", "back_answer": "I have been"},
            {"front": "A different front", "back_answer": "i  WENT"},
        ]
        with ThreadPoolExecutor(max_workers=3) as pool:
            batches = list(pool.map(db.add_flashcards, [cards] * 3))
        self.assertEqual(sum(map(len, batches)), 1)
        self.assertEqual(db.get_due_flashcards()["due_cards"][0]["category"], "Grammar")

    def test_concurrent_card_reviews_do_not_skip_an_interval(self):
        card = db.add_flashcards([{"front": "Eu fui", "back_answer": "I went"}])[0]
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: db.review_flashcard(card["id"], "good"), range(4)))
        self.assertEqual({r["repetitions"] for r in results}, {1})
        self.assertEqual(len({r["next_review_at"] for r in results}), 1)
        self.assertEqual(db.get_due_flashcards()["due_count"], 0)
        self.assertIn("error", db.review_flashcard(999, "good"))
        with self.assertRaises(ValueError):
            db.review_flashcard(card["id"], "invalid")

    def test_interval_preview_matches_schedule_and_again_resets_progress(self):
        clock = datetime(2026, 1, 1, tzinfo=timezone.utc)
        day = 86400
        with patch.object(db, "datetime") as mock_time:
            mock_time.now.return_value = clock
            db.add_flashcards([{"front": "Eu fui", "back_answer": "I went"}])
            for rating, seconds in [
                ("good", day), ("good", 6 * day), ("good", 15 * day),
                ("again", 60), ("easy", 4 * day), ("hard", 3 * day),
            ]:
                due = db.get_due_flashcards()
                self.assertIsNone(due["next_review_at"])
                card = due["due_cards"][0]
                self.assertEqual(card["review_intervals"][rating], seconds)
                db.review_flashcard(card["id"], rating)
                clock += timedelta(seconds=seconds)
                waiting = db.get_due_flashcards()
                self.assertEqual(waiting["next_review_at"], clock.isoformat())
                self.assertEqual(waiting["mastered_count"], int(seconds >= 7 * day))
                self.assertEqual(waiting["due_count"], 0)
                mock_time.now.return_value = clock
