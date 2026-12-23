"""AI Reader screen with live rows. Run from kindle-trmnl: python3 tests/test_reader_screen.py"""
from datetime import datetime
from pathlib import Path
import http.client
import json
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import library
import reader_bridge
import reader_screen
import server as s

KEY = "15d228d9f6b10289"
WAITING = {"paper": {"date": "2026-12-23", "headline": "A very long headline " * 6}, "due": 12, "pick": "A first pick"}
ROWS = ["reader_claude", "reader_ask", "reader_memory", "reader_paper", "reader_revision", "scout_page"]


def hit(c, x, y):
    """The zone KOReader would use: the first one under the finger."""
    u, v = x / s.LW, y / s.LH
    return next(z for z in c.zones if z["x"] <= u <= z["x"] + z["w"] and z["y"] <= v <= z["y"] + z["h"])


class ReaderScreenTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        for p in (patch.object(library, "BOOKS", root), patch.object(s, "now", return_value=datetime(2026, 12, 23, 20, 40)),
                  patch.multiple(s, S={}, CFG=dict(s.DEFAULT_CFG, screens=["today", "books"]), IMG_DIR=str(root), STATE_PATH=str(root / "t.json"))):
            p.start()
            self.addCleanup(p.stop)
        (root / f"100M Offers How To - {KEY}.pdf").write_bytes(b"x" * 10)

    def draw(self, waiting, device_books="-"):
        with patch.object(reader_screen, "fetch", return_value=waiting):
            return s.draw_reader(device_books)

    def test_every_row_still_opens_its_tool(self):
        for waiting in (WAITING, {}):
            c = self.draw(waiting, KEY)
            for i, action in enumerate(ROWS):
                z = hit(c, 300, reader_screen.TOP + i * reader_screen.ROW + 20)
                self.assertEqual(z["a"], action)
                self.assertNotIn("length", z)

    def test_library_is_separate_from_spoiler_safe_memory(self):
        c = self.draw(WAITING)
        y = reader_screen.TOP + 2 * reader_screen.ROW
        self.assertEqual(hit(c, 640, y - 20)["a"], "reader_library")
        self.assertEqual(hit(c, 350, y - 20)["a"], "reader_memory")
        self.assertEqual(hit(c, 620, y + 20)["a"], "reader_memory")
        self.assertIn("/api/koreader/library", reader_bridge.POST)

    def test_paper_buttons_choose_the_length(self):
        c = self.draw(WAITING)
        found = [z for z in c.zones if z.get("length")]
        self.assertEqual([z["length"] for z in found], ["5", "15", "deep"])
        for z in found:
            x, y = (z["x"] + z["w"] / 2) * s.LW, (z["y"] + z["h"] / 2) * s.LH
            self.assertEqual(hit(c, x, y), z)  # the button wins over the row behind it
            self.assertGreaterEqual(z["w"] * s.LW, 70)
            self.assertGreaterEqual(z["h"] * s.LH, 38)

    def test_rows_say_what_is_waiting(self):
        self.assertEqual(library.current_title(KEY + "," + KEY), "100M Offers How To")
        for other in ("-", None, "", "ffffffffffffffff"):
            self.assertIsNone(library.current_title(other))
        live = reader_screen.details(WAITING, "Economics: A Subtitle", "2026-12-23")
        self.assertEqual(live["reader_ask"], "This page of Economics")
        self.assertEqual(live["reader_memory"], "Earlier pages of Economics")
        self.assertEqual(live["reader_paper"], WAITING["paper"]["headline"])
        self.assertEqual(live["reader_revision"], "12 cards due today")
        self.assertEqual(live["reader_scout"], "A first pick")
        # An older paper says which day it is from
        self.assertTrue(reader_screen.details(WAITING, None, "2026-12-24")["reader_paper"].startswith("23 Dec · "))
        self.assertEqual(reader_screen.details({"due": 1}, None, "")["reader_revision"], "1 card due today")
        self.assertIn("Nothing due", reader_screen.details({"due": 0}, None, "")["reader_revision"])
        self.assertEqual(reader_screen.details({"paper": None, "pick": None}, None, ""), {})

    def test_the_kindle_request_shows_the_open_book(self):
        with patch.object(reader_screen, "fetch", return_value={}), patch.object(reader_screen, "draw", wraps=reader_screen.draw) as draw:
            s.render("reader", device_books=KEY + "," + KEY, reading_tools=True, landscape=True)
            s.render("reader")
        self.assertEqual([call.args[4] for call in draw.call_args_list], ["100M Offers How To", None])

    def test_fetch_is_short_and_never_breaks_the_screen(self):
        def answer(status, body):
            resp = MagicMock(status=status)
            resp.read.return_value = json.dumps(body).encode()
            return MagicMock(getresponse=MagicMock(return_value=resp))
        token = MagicMock(read_text=MagicMock(return_value="t" * 43))
        with patch.object(reader_bridge, "TOKEN", token):
            with patch.object(http.client, "HTTPConnection", return_value=answer(200, WAITING)) as conn:
                self.assertEqual(reader_screen.fetch(), WAITING)
                self.assertLessEqual(conn.call_args.kwargs["timeout"], 3)
                # The Kindle itself still gets the long timeout, for slow AI answers
                reader_bridge.forward({"path": "/api/daily/book?mode=15"})
                self.assertEqual(conn.call_args.kwargs["timeout"], 40)
            with patch.object(http.client, "HTTPConnection", return_value=answer(404, {"error": "old server"})):
                self.assertEqual(reader_screen.fetch(), {})
            for problem in (OSError, TimeoutError, http.client.BadStatusLine("x")):
                with patch.object(http.client, "HTTPConnection", side_effect=problem):
                    self.assertEqual(reader_screen.fetch(), {})
        for path in ("/api/daily/book", "/api/daily/book?mode=15&x=1", "/api/daily/book?mode=../etc"):
            with self.assertRaises(ValueError):
                reader_bridge.forward({"path": path})


if __name__ == "__main__":
    unittest.main()
