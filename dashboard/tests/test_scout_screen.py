"""Opportunities screen. Run from kindle-trmnl: python3 tests/test_scout_screen.py"""
from pathlib import Path
import json
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import server as s
import reader_screen
import scout_screen

PICKS = [{"kind": k, "title": f"Pick {i}", "summary": "A short summary of the pick. " * 6, "why": "",
          "action": "Try it this week.", "url": f"https://example.com/{i}", "source": "Example",
          "deadline": "2027-01-25" if i == 3 else ""}
         for i, k in enumerate(["idea", "idea", "job", "job", "tool", "tool", "learn", "learn"])]
DATA = {"date": "2026-12-23", "count": 8, "picks": PICKS, "text": "..."}


def zones(c, **match):
    return [z for z in c.zones if all(z.get(k) == v for k, v in match.items())]


class ScoutScreenTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        reset = patch.multiple(s, S=dict(tasks=[], next_id=1, last_screen="today", idx=0, pin=None),
                               CFG=dict(s.DEFAULT_CFG, screens=["today", "todo"], device_key="example"),
                               IMG_DIR=str(root), STATE_PATH=str(root / "test.json"))
        reset.start()
        self.addCleanup(reset.stop)
        scout_screen._cache.update(at=0.0, data=None)

    def test_reader_row_opens_the_dashboard_screen(self):
        c = reader_screen.draw(s.Canvas("reader", "Aviato Reader"), s.F, s.fit)
        self.assertEqual(len(zones(c, a="scout_page", p=0)), 1)
        self.assertEqual(zones(c, a="reader_scout"), [])  # no plugin call any more
        self.assertEqual(len(zones(c, a="reader_ask")), 1)

    def test_three_pages_and_tap_to_turn(self):
        with patch.object(scout_screen, "fetch", return_value=(DATA, None)):
            first = s.draw_scout()
            self.assertEqual(len(zones(first, a="scout_page", p=1)), 2)  # chip + picks area
            self.assertTrue(s.do_action({"a": "scout_page", "p": "1"}))
            self.assertEqual((s.S["pin"], s.S["scout_page"]), ("scout", 1))
            second = s.draw_scout()
            self.assertEqual(len(zones(second, a="scout_page", p=2)), 2)
            self.assertNotEqual(first.im.tobytes(), second.im.tobytes())
            self.assertTrue(s.do_action({"a": "scout_page", "p": "2"}))
            self.assertEqual(len(zones(s.draw_scout(), a="scout_page", p=0)), 2)  # wraps to the first page
            # The header keeps the AI Reader chip as the way back
            s.CFG["_reader_enabled"] = True
            self.assertEqual(len(zones(s.draw_scout(), a="show", screen="reader")), 1)

    def test_long_text_stays_inside_its_block(self):
        # The longest pick must not run into the divider below it or the footer.
        long = dict(PICKS[3], title="A long title " * 9, summary="Several words here. " * 20, action="Do this next. " * 12)
        for extra in ({}, {"action": ""}):
            with patch.object(scout_screen, "fetch", return_value=(dict(DATA, picks=[dict(long, **extra)] * 3), None)):
                im = s.draw_scout().im.convert("L")
            for i in range(1, 4):
                rule = scout_screen.TOP + i * scout_screen.BLOCK - 6 if i < 3 else scout_screen.FOOT - 4
                gap = im.crop((s.CX, rule - 3, s.CR, rule)).getextrema()
                self.assertEqual(gap, (255, 255), f"text touches the line under pick {i}")

    def test_page_past_the_end_shows_the_last_page(self):
        s.S["scout_page"] = 9
        with patch.object(scout_screen, "fetch", return_value=(DATA, None)):
            self.assertEqual(len(zones(s.draw_scout(), a="scout_page", p=0)), 2)

    def test_bad_taps_are_refused(self):
        self.assertFalse(s.do_action({"a": "scout_page", "p": "-1"}))
        self.assertFalse(s.do_action({"a": "scout_page"}))
        self.assertFalse(s.do_action({"a": "scout_other", "p": "1"}))

    def test_error_screen_offers_retry(self):
        with patch.object(scout_screen, "fetch", return_value=(None, "No picks yet.")):
            c = s.draw_scout()
        self.assertEqual(len(zones(c, a="scout_page", p=0)), 1)

    def test_fetch_caches_and_keeps_stale_picks_on_error(self):
        def conn(status, body):
            resp = MagicMock(status=status)
            resp.read.return_value = json.dumps(body).encode()
            return MagicMock(getresponse=MagicMock(return_value=resp))
        token = MagicMock(read_text=MagicMock(return_value="t" * 43))
        with patch.object(scout_screen.reader_bridge, "TOKEN", token):
            with patch.object(scout_screen.http.client, "HTTPConnection", return_value=conn(200, DATA)) as http:
                self.assertEqual(scout_screen.fetch(clock=lambda: 1000.0), (DATA, None))
                scout_screen.fetch(clock=lambda: 1200.0)  # inside the cache window
                self.assertEqual(http.call_count, 1)
            with patch.object(scout_screen.http.client, "HTTPConnection", side_effect=OSError):
                self.assertEqual(scout_screen.fetch(clock=lambda: 5000.0), (DATA, None))
            scout_screen._cache.update(at=0.0, data=None)
            body = {"error": "The scout is searching the web now. Try again in a few minutes."}
            with patch.object(scout_screen.http.client, "HTTPConnection", return_value=conn(404, body)):
                self.assertEqual(scout_screen.fetch(), (None, body["error"]))
            with patch.object(scout_screen.http.client, "HTTPConnection", side_effect=OSError):
                data, error = scout_screen.fetch()
                self.assertIsNone(data)
                self.assertIn("unavailable", error)

    def test_render_for_reader_rotates_the_screen(self):
        with patch.object(scout_screen, "fetch", return_value=(DATA, None)):
            png, z = s.render_for_reader("scout", rotated=True)
        self.assertTrue(png.startswith(b"\x89PNG"))
        self.assertTrue(any(x.get("a") == "scout_page" for x in z))


if __name__ == "__main__":
    unittest.main()
