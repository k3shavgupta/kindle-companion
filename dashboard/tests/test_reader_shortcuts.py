"""Books shortcuts on an 800 × 600 dashboard with the paired KOReader plugin."""
from datetime import datetime
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import library
import server as s


class ReaderShortcutsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        screens = ["weather", "lyrics", "today", "habits", "calendar", "note", "todo", "books"]
        # A wide weekday and month, plus the maximum battery label.
        for p in (patch.object(library, "BOOKS", self.root),
                  patch.object(s, "now", return_value=datetime(2026, 5, 6, 23, 58)),
                  patch.multiple(s, CFG=dict(s.DEFAULT_CFG, screens=screens), S={"battery": 100},
                                 IMG_DIR=str(self.root), STATE_PATH=str(self.root / "state.json"))):
            p.start()
            self.addCleanup(p.stop)
        for i, (title, author) in enumerate((
            ("The Time Machine", "H. G. Wells"),
            ("A Study in Scarlet", "Arthur Conan Doyle"),
            ("Around the World in Eighty Days", "Jules Verne"),
            ("The Adventures of Sherlock Holmes and Other Stories", "Arthur Conan Doyle"),
            ("The Wonderful Wizard of Oz", "L. Frank Baum"),
        )):
            with zipfile.ZipFile(self.root / f"{title} - {i:016x}.epub", "w") as z:
                z.writestr("META-INF/container.xml", '<container><rootfile full-path="b.opf"/></container>')
                z.writestr("b.opf", f"<package><metadata><title>{title}</title>"
                                    f"<creator>{author}</creator></metadata></package>")
                z.writestr("sample", bytes(1024 * (188 + i * 61)))
        self.header = ",".join(f"{n:016x}" for n in (0, 0, 2))

    def test_shortcuts_fit_between_title_and_time(self):
        canvas = s.draw_books(self.header, reading_tools=True)
        self.assertEqual(canvas.im.size, (800, 600))
        tools = [z for z in canvas.zones if z.get("screen") == "reader"]
        self.assertEqual([z["a"] for z in tools], ["show"])
        left = canvas.title_end
        for z, label in zip(tools, ("AI Reader",)):
            x, y = z["x"] * s.LW, z["y"] * s.LH
            w, h = z["w"] * s.LW, z["h"] * s.LH
            self.assertGreaterEqual(x - left, 8)
            self.assertGreaterEqual(w, canvas.d.textlength(label, font=s.F(17, "SemiBold")) + 20)
            self.assertGreaterEqual(h, 44)
            self.assertGreater(y, 0)
            self.assertLess(y + h, s.HEAD)
            left = x + w
        self.assertGreaterEqual(canvas.header_right - left, 8)
        for legacy in (s.draw_books(self.header), s.draw_books(None, reading_tools=True)):
            self.assertFalse(any(z.get("screen") == "reader" for z in legacy.zones))

    def test_rotated_first_hit_routing(self):
        for angle in (90, 270):
            s.CFG["rotation"] = angle
            name, zones = s.render("books", device_books=self.header, reading_tools=True)
            with Image.open(self.root / (name + ".png")) as image:
                self.assertEqual(image.size, (600, 800))
                self.assertEqual(image.rotate(-angle, expand=True).tobytes(),
                                 s.draw_books(self.header, reading_tools=True).im.tobytes())
            # Mirror TrmnlDisplay:zoneAt. The general controls zone comes last.
            for x, y, action in ((289, 29, "show"), (431, 29, "controls"),
                                 (151, 29, "controls"), (603, 29, "controls"), (747, 29, "controls"),
                                 (187, 90, "books_shelf"), (555, 90, "input"), (688, 177, "book_open"),
                                 (703, 562, "books_page"), (41, 562, "show")):
                with self.subTest(angle=angle, point=(x, y)):
                    u, v = (y / 600, 1 - x / 800) if angle == 90 else (1 - y / 600, x / 800)
                    hits = [z["a"] for z in zones if z["x"] <= u <= z["x"] + z["w"]
                            and z["y"] <= v <= z["y"] + z["h"]]
                    self.assertEqual(hits, [action, "controls"] if action == "show" and y == 29 else [action])
