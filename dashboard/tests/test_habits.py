"""E-ink tap, calendar, history and Studio regression tests. No live data."""
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import server as s
import habits


class HabitTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.day = date(2028, 3, 1)
        self.rows = [{"id": f"key{i}", "name": f"Habit {i}"} for i in range(1, 13)]
        self.cfg = dict(s.DEFAULT_CFG, screens=["weather", "habits", "note"], habits=self.rows)
        self.state = dict(pin=None, idx=0, last_screen="habits", rotate=True, habit_log={})
        mock = patch.multiple(s, S=self.state, CFG=self.cfg, IMG_DIR=tmp.name,
                              STATE_PATH=str(Path(tmp.name) / "state.json"),
                              now=lambda: datetime.combine(self.day, datetime.min.time()))
        mock.start()
        self.addCleanup(mock.stop)

    def zone(self, **match):
        return next(z for z in s.draw_habits().zones if all(z.get(k) == v for k,v in match.items()))

    def press(self, **match):
        zone = self.zone(**match)
        self.assertTrue(s.do_action(zone))
        self.assertEqual(s.next_screen(), "habits")
        return zone

    def test_undo_retry_and_save(self):
        mark = dict(a="habits_mark", id="key12")
        first = self.press(**mark)
        self.assertTrue(s.do_action(first))
        self.assertEqual(self.state["habit_log"], {"2028-03-01":{"key12":"done"}})
        for mode in ("miss", "skip"):
            self.press(a="habits_mode", mode=mode)
            self.press(**mark)
            self.assertTrue(s.do_action(first))  # old copy can't replace a newer choice
            disk = json.loads(Path(s.STATE_PATH).read_text())
            self.assertEqual(disk["habit_log"]["2028-03-01"]["key12"], mode)
        self.press(**mark)
        self.assertEqual(self.state["habit_log"], {})
        self.press(a="show", screen="habits")
        self.assertEqual(self.zone(**mark)["mark"], "done")

    def test_week_month_backfill_and_midnight(self):
        self.press(a="habits_view", view="month")
        self.press(a="habits_view", view="month", day="2028-02-29")
        self.assertFalse(any(z["a"] == "habits_mark" for z in s.draw_habits().zones))
        self.press(a="habits_view", view="week", day="2028-02-29")
        self.press(a="habits_mark", id="key8", day="2028-02-29")
        self.assertEqual(self.state["habit_log"], {"2028-02-29":{"key8":"done"}})
        self.press(a="habits_view", view="day", day="2028-02-27")
        self.assertEqual(self.zone(a="habits_mark")["day"], "2028-02-27")
        self.day += timedelta(days=1)
        self.assertEqual(self.zone(a="habits_mark")["day"], "2028-03-02")

    def test_invalid_taps(self):
        tap = self.zone(a="habits_mark")
        for change in (dict(id="absent"), dict(day="2028-03-02"), dict(day="2028-02-31"),
                       dict(day=""), dict(mark="bogus"), dict(a="habits_view", view="bogus")):
            self.assertFalse(s.do_action({**tap, **change}))
        self.assertFalse(self.state["habit_log"])

    def test_streak_skips_and_gaps(self):
        log = {"2028-02-27": {"key1": "done"}, "2028-02-28": {"key1": "skip"},
               "2028-02-29": {"key1": "done"}}
        self.assertEqual(habits.streak(log, "key1", self.day), 2)
        self.assertEqual(habits.streak(log, "key1", self.day + timedelta(days=1)), 0)
        log[self.day.isoformat()] = {"key1": "miss"}
        self.assertEqual(habits.streak(log, "key1", self.day), 0)

    def test_settings_do_not_truncate_or_lose_renames(self):
        cfg = s.clean_settings({"habits":[dict(r, name=r["name"]+" edited") for r in self.rows]})
        self.assertEqual([h["id"] for h in cfg["habits"]], [h["id"] for h in self.rows])
        self.assertEqual(habits.settings([{"name":"Gym"}], [{"name":"Gym"}])[0]["id"], "Gym")
        for invalid in (self.rows+[{"name":"Extra"}], [{"name":"   "}],
                        [{"name":"Test"}, {"name":" test "}]):
            with self.assertRaises(ValueError):
                s.clean_settings({"habits":invalid})

    def test_touch_layout(self):
        self.state["battery"] = "100"
        for view, count in (("day", 12), ("week", 84), ("month", 0)):
            habits.select(self.state, self.day, view)
            for rotation in (90, 270):
                self.cfg["rotation"] = rotation
                _, zones = s.render("habits")
                self.assertEqual(sum(z["a"]=="habits_mark" for z in zones), count)
                for zone in zones:
                    x,y = zone["x"]+zone["w"]/2, zone["y"]+zone["h"]/2
                    self.assertTrue(0 <= x <= 1 and 0 <= y <= 1)
                    hits = [z for z in zones if z["x"] <= x <= z["x"]+z["w"]
                            and z["y"] <= y <= z["y"]+z["h"]]
                    self.assertEqual(hits, [zone])
        for size in range(13):
            self.cfg["habits"] = self.rows[:size]
            habits.select(self.state, self.day)
            self.assertEqual(sum(z["a"]=="habits_mark" for z in s.draw_habits().zones), size)
