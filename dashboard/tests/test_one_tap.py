"""One tap, one request: the reply carries the next screen, its tap zones and the picture."""
from datetime import datetime
from http.server import ThreadingHTTPServer
from pathlib import Path
import base64
import io
import json
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.request

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import server as s

SCREENS = ["quote", "weather", "lyrics", "today", "habits", "todo", "books"]


class OneTapTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        # The same empty state server.py starts with, plus a screen already on show
        state = {"pin": None, "idx": 0, "tasks": [], "habit_log": {}, "events": [], "weather": {}, "news": [],
                 "quote": {}, "photo_i": 0, "next_id": 1, "last_screen": "today", "rotate": True}
        for p in (patch.object(s, "now", return_value=datetime(2026, 5, 6, 12, 0).astimezone()),
                  patch.object(s.library, "BOOKS", root),
                  patch.multiple(s, CFG=dict(s.DEFAULT_CFG, screens=SCREENS, device_key="k", port=0, rotation=90),
                                 S=state, IMG_DIR=str(root), STATE_PATH=str(root / "state.json"))):
            p.start()
            self.addCleanup(p.stop)
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), s.Handler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)

    def get(self, path, **headers):
        url = f"http://127.0.0.1:{self.http.server_port}{path}"
        request = urllib.request.Request(url, headers={"access-token": "k", **headers})
        with urllib.request.urlopen(request, timeout=10) as r:
            return json.loads(r.read())

    def picture(self, reply):
        return Image.open(io.BytesIO(base64.b64decode(reply["image"])))

    def test_tap_answers_with_the_next_screen(self):
        reply = self.get("/kindle/act?a=show&screen=habits", **{"X-Dash": "-", "percent-charged": "61"})
        self.assertTrue(reply["ok"])
        self.assertTrue(reply["filename"].startswith("habits-"))
        self.assertEqual(self.picture(reply).size, (800, 600))
        self.assertEqual((reply["rotation"], s.S["battery"], s.S["last_screen"]), (90, "61", "habits"))

    def test_picture_is_left_out_when_already_shown(self):
        first = self.get("/api/display", **{"X-Dash": "-"})
        s.S["pin"] = s.S["last_screen"]  # ask for the same screen again
        again = self.get("/api/display", **{"X-Dash": first["filename"]})
        self.assertEqual(again["filename"], first["filename"])
        self.assertNotIn("image", again)
        self.assertEqual(again["zones"], first["zones"])

    def test_tap_that_no_longer_applies_stays_put(self):
        # Rotation is on, so an ordinary refresh would move to another screen
        reply = self.get("/kindle/act?a=todo_done&id=missing&v=1", **{"X-Dash": "-"})
        self.assertFalse(reply["ok"])
        self.assertTrue(reply["filename"].startswith("today-"))

    def test_night_replies_let_the_kindle_sleep(self):
        def at(hour, minute=0, **state):
            when = datetime(2026, 5, 6, hour, minute).astimezone()
            with patch.object(s, "now", return_value=when), patch.dict(s.S, state):
                reply = self.get("/api/display", **{"X-Dash": "-"})
            return reply.get("quiet"), reply["refresh_rate"]
        self.assertEqual(at(12), (None, 1800))
        self.assertEqual(at(22, 59), (None, 1800))
        self.assertEqual(at(23), (True, 8 * 3600))
        self.assertEqual(at(2, 30), (True, 4.5 * 3600))
        self.assertEqual(at(7), (None, 1800))
        self.assertIsNone(at(23, static=True)[0])  # a pinned picture stays as it was
        self.assertIsNone(at(23, wifi_hold_until="2026-05-07T00:00:00+05:30")[0])

    def test_older_plugin_is_unchanged(self):
        self.assertEqual(self.get("/kindle/act?a=show&screen=habits"), {"ok": True})
        reply = self.get("/api/display")
        self.assertFalse({"image", "rotation"} & set(reply))
        self.assertFalse([z for z in reply["zones"] if z["a"] == "back"])
        with Image.open(Path(s.IMG_DIR) / (reply["filename"] + ".png")) as im:
            self.assertEqual(im.size, (600, 800))

    def test_back_to_book_is_in_the_bottom_left_of_every_screen(self):
        for screen in s.DRAW:
            if screen == "scout":  # this one calls Aviato Reader
                continue
            _, zones = s.render(screen, landscape=True)
            hit = next(z for z in zones if z["x"] <= 0.05 <= z["x"] + z["w"] and z["y"] <= 0.97 <= z["y"] + z["h"])
            self.assertEqual(hit["a"], "back", screen)
            self.assertEqual(sum(z["a"] == "show" and z["x"] == 0 for z in zones), len(SCREENS), screen)
        self.assertNotIn("_back", s.CFG)


if __name__ == "__main__":
    unittest.main()
