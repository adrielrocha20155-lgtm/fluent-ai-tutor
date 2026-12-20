import os
import tempfile
import unittest
from fastapi.testclient import TestClient

import server.db as db
import server.main as main_mod


class MultiUserAuthTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        self.tmp.close()
        self.prev_db = db.DB_PATH
        self.prev_dev = main_mod.DEV_MODE
        self.prev_invite = main_mod.INVITE_CODE
        self.prev_limit = main_mod.DAILY_LESSON_LIMIT
        db.DB_PATH = self.tmp.name
        db.init_db()
        main_mod.DEV_MODE = False
        main_mod.INVITE_CODE = "FLUENTIA2026"
        main_mod.DAILY_LESSON_LIMIT = 2

    def tearDown(self) -> None:
        main_mod.DEV_MODE = self.prev_dev
        main_mod.INVITE_CODE = self.prev_invite
        main_mod.DAILY_LESSON_LIMIT = self.prev_limit
        db.DB_PATH = self.prev_db
        try:
            os.remove(self.tmp.name)
        except OSError:
            pass

    def test_invite_register_login_and_isolation(self) -> None:
        with TestClient(main_mod.app) as client:
            # Unauthenticated blocked when DEV_MODE=False
            self.assertEqual(client.get("/api/lessons/profile").status_code, 401)
            self.assertEqual(client.get("/api/users/me").status_code, 401)

            # Wrong invite code rejected
            r_bad = client.post(
                "/api/users/register",
                json={"email": "a@test.com", "password": "secret123", "display_name": "Alice", "invite_code": "WRONG"},
            )
            self.assertEqual(r_bad.status_code, 403)

            # Register Alice
            r_alice = client.post(
                "/api/users/register",
                json={"email": "a@test.com", "password": "secret123", "display_name": "Alice", "invite_code": "FLUENTIA2026"},
            )
            self.assertEqual(r_alice.status_code, 200)
            alice_token = r_alice.json()["access_token"]
            alice_hdr = {"Authorization": f"Bearer {alice_token}"}

            # Alice logs 1 lesson
            r_log = client.post(
                "/api/lessons/log",
                headers=alice_hdr,
                json={
                    "lesson_id": "a2-1",
                    "level": "A2",
                    "title": "Daily Routine",
                    "score": 4,
                    "went_well": ["Clear sentences"],
                    "needs_work": [],
                    "weak_areas": ["prepositions"],
                },
            )
            self.assertEqual(r_log.status_code, 200)
            self.assertEqual(r_log.json()["profile"]["total_lessons"], 1)

            # Register Bob in a fresh client -> Bob has 0 lessons (isolated)
            with TestClient(main_mod.app) as bob_client:
                r_bob = bob_client.post(
                    "/api/users/register",
                    json={"email": "b@test.com", "password": "secret123", "display_name": "Bob", "invite_code": "FLUENTIA2026"},
                )
                self.assertEqual(r_bob.status_code, 200)
                bob_prof = bob_client.get("/api/lessons/profile").json()
                self.assertEqual(bob_prof["total_lessons"], 0)

            # Daily quota check (limit=2)
            client.post(
                "/api/lessons/log",
                headers=alice_hdr,
                json={"lesson_id": "a2-2", "level": "A2", "title": "Past", "score": 4},
            )
            r_auth = client.post("/api/auth", headers=alice_hdr, json={})
            self.assertEqual(r_auth.status_code, 429)


if __name__ == "__main__":
    unittest.main()
