"""Dashboard book navigation with temporary, private fixtures."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import library
import server as s


class BooksScreenTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.screens = ["weather", "lyrics", "today", "habits", "calendar", "note", "todo", "books"]
        self.state = dict(pin=None, idx=0, rotate=True, last_screen="books", battery=100)
        for p in (patch.object(library, "BOOKS", root), patch.multiple(
                s, S=self.state, CFG=dict(s.DEFAULT_CFG, screens=self.screens),
                IMG_DIR=str(root), STATE_PATH=str(root/"state.json"))):
            p.start()
            self.addCleanup(p.stop)
        for i in range(7):
            (root / f"Book {i} - {i:016x}.pdf").write_bytes(b"%PDF-demo")
        with zipfile.ZipFile(root / "Last - 1122334455667788.epub", "w") as z:
            z.writestr("META-INF/container.xml", '<container><rootfile full-path="b.opf"/></container>')
            z.writestr("b.opf", '<package><metadata><title>Emma</title><creator>Jane Austen</creator></metadata></package>')
        self.header = "1122334455667788,1122334455667788,0000000000000005"

    def zones(self, action):
        return [z for z in s.draw_books(self.header).zones if z["a"] == action]

    def tap(self, action):
        self.assertTrue(s.do_action(action))
        self.assertEqual(s.next_screen(), "books")

    def test_resume_search_shelf_and_paging(self):
        self.tap(dict(a="show", screen="books"))
        initial = self.zones("book_open")
        self.assertEqual(len(initial), 4)
        self.assertTrue(initial[0]["name"].endswith(".epub"))
        self.assertFalse(s.do_action(initial[0]))  # only the device opens files
        self.tap(self.zones("books_page")[0])
        self.assertEqual(len(self.zones("book_open")), 4)
        self.tap(self.zones("books_page")[0])
        self.assertEqual(self.zones("book_open"), initial)
        self.tap(dict(a=self.zones("input")[0]["act"], text="  aUsTen  "))
        self.assertEqual(self.zones("book_open"), initial[:1])
        self.tap(self.zones("books_search")[0])
        self.tap(dict(a="books_shelf", shelf="local"))
        self.assertEqual(len(self.zones("book_open")), 2)
        self.tap(dict(a="books_search", text="absent"))
        self.assertFalse(self.zones("book_open"))
        self.tap(dict(a="show", screen="books"))
        self.assertEqual(self.zones("book_open"), initial)
        for action in (dict(a="books_page", page="-5"), dict(a="books_shelf", shelf="../other")):
            self.assertFalse(s.do_action(action))

    def test_studio_rotation_and_older_readers(self):
        self.assertEqual(s.clean_settings({"screens":self.screens+["quote"]})["screens"], self.screens)
        self.assertFalse(any(z["a"] == "book_open" for z in s.draw_books(None).zones))
        for rotation in (90, 270):
            s.CFG["rotation"] = rotation
            _, zones = s.render("books", device_books=self.header)
            self.assertEqual([z["screen"] for z in zones if z["a"] == "show"], self.screens)
            for zone in zones:
                x, y = zone["x"] + zone["w"]/2, zone["y"] + zone["h"]/2
                self.assertTrue(0 < x < 1 and 0 < y < 1)
                hits = [z for z in zones if z["x"] <= x <= z["x"]+z["w"] and z["y"] <= y <= z["y"]+z["h"]]
                self.assertEqual(hits, [zone])

    def test_title_wrapping(self):
        draw = s.draw_books().d
        face = s.F(23, "SemiBold")
        for name in ("Short title", "How Things Work: A detailed guide to household appliances",
                     "A very long title " * 10, "W" * 180):
            lines = library.title_lines(draw, name.strip(), face, 504, s.fit)
            self.assertTrue(1 <= len(lines) <= 2)
            self.assertTrue(all(draw.textlength(line, font=face) <= 504 for line in lines))
            if name.startswith("How"):
                self.assertEqual(lines, ["How Things Work:", "A detailed guide to household appliances"])
