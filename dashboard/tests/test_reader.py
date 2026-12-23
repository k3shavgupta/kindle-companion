"""Run from kindle-trmnl with python3 -m unittest discover -s tests."""
from datetime import date, timedelta
from pathlib import Path
import base64
import hashlib
import json
import sys
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import server as s
import library
import todo


class ReaderTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.root = root
        for module, attrs in ((s, dict(S=dict(tasks=[], next_id=1, last_screen="todo", idx=0, pin=None),
                                      CFG=dict(s.DEFAULT_CFG, screens=["today", "todo"], device_key="example"),
                                      IMG_DIR=str(root), STATE_PATH=str(root / "test.json"))),
                              (library, dict(ROOT=root, BOOKS=root / "books"))):
            reset = patch.multiple(module, **attrs)
            reset.start()
            self.addCleanup(reset.stop)

    def test_touch_and_schedule(self):
        for i in range(8):
            self.assertTrue(s.do_action(dict(a="todo_add", text="Read book " + str(i))))
        self.assertEqual(len(todo.groups(s.S, s.today().isoformat())["Open"]), 8)
        self.assertTrue(s.do_action(dict(a="todo_list", tab="Open", page="1")))
        self.assertEqual(sum(z["a"] == "todo_done" for z in s.draw_todo().zones), 3)
        self.assertTrue(s.do_action(dict(a="todo_star", id="t1", v="1")))
        s.do_action(dict(a="todo_list", tab="Open"))
        first = next(z for z in s.draw_todo().zones if z["a"] == "todo_detail")
        self.assertEqual(first["id"], "t1")
        self.assertTrue(s.do_action(first))
        future = (s.today() + timedelta(days=1)).isoformat()
        self.assertTrue(s.do_action(next(z for z in s.draw_todo().zones if z.get("due") == future)))
        self.assertFalse(any(z.get("id") == "t1" for z in s.draw_today().zones))
        self.assertEqual(len(todo.groups(s.S, future)["Open"]), 8)
        self.assertEqual(s.S["todo_tab"], "Later")
        for value in ("1", "1", "0"):
            self.assertTrue(s.do_action(dict(a="todo_done", id="t1", v=value)))
            self.assertEqual(bool(s.S["tasks"][0]["done"]), value == "1")
        self.assertFalse(s.do_action(dict(a="todo_due", id="t1", due="bad")))
        self.assertEqual(json.loads(Path(s.STATE_PATH).read_text())["tasks"], s.S["tasks"])
        for rotation in (90, 270):
            s.CFG["rotation"] = rotation
            _, zones = s.render("todo")
            for z in zones:
                for pos, size in (("x","w"), ("y","h")):
                    self.assertTrue(-1e-6 <= z[pos] < z[pos]+z[size] <= 1.000001)

    def test_long_task_leaves_room_for_date_and_controls(self):
        name = "W" * 120
        day = date(2026, 12, 22)
        todo.update(s.S, dict(add=name, star=True, due="2025-09-29"), day.isoformat())

        def rendered_labels():
            canvas = s.Canvas("todo", "To-do")
            with patch.object(canvas.d, "text", wraps=canvas.d.text) as draw:
                todo.draw(canvas, s.S, day, s.F, s.wrap)
            return [(label, canvas.d.textbbox(point, label, font=kw["font"], anchor=kw["anchor"]))
                    for (point, label), kw in draw.call_args_list]

        labels = rendered_labels()
        first, second = [(text, box) for text, box in labels if text.startswith("W")]
        due = next(box for text, box in labels if text.startswith("!"))
        self.assertTrue(second[0].endswith("…"))
        self.assertLess(first[1][3], second[1][1])
        for _, (left, top, right, bottom) in (first, second):
            self.assertGreaterEqual(left, 170)
            self.assertLessEqual(right + 12, due[0])
            self.assertGreater(top, 130)
            self.assertLess(bottom, 210)

        s.S["todo_detail"] = "t1"
        labels = rendered_labels()
        lines = [(text, box) for text, box in labels if text.startswith("W")]
        self.assertEqual("".join(text for text, _ in lines), name)
        self.assertLess(lines[-1][1][3], dict(labels)["Schedule"][1])

    def test_studio_and_old_tasks(self):
        s.S["tasks"] = [{"name":"Old task", "done":None, "id":"old"}]
        day = date.today().isoformat()
        self.assertTrue(todo.update(s.S, {"id":"old", "star":True, "name":"Review"}, day))
        self.assertFalse(todo.update(s.S, {"add":" ", "due":"bad"}, day))
        self.assertFalse(todo.update(s.S, {"id":"old","name":"Oops","due":"bad"}, day))
        self.assertEqual(s.S["tasks"][0]["name"],"Review")
        s.do_action(dict(a="task", id="old"))
        self.assertEqual(todo.groups(s.S,day)["Done"][0]["id"],"old")
        todo.update(s.S, {"clear_done":True}, day)
        self.assertFalse(s.S["tasks"])

    def test_private_catalog(self):
        library.BOOKS.mkdir()
        data = b"%PDF-example"
        name = "a1b2c3d4e5f60789.pdf"
        (library.BOOKS / ("Book - " + name)).write_bytes(data)
        (library.BOOKS / "Hidden - 0000000000000000.pdf").symlink_to(self.root / "other")
        (self.root / "other").write_text("out of scope")
        header = "Basic " + base64.b64encode(b"reader:example").decode()
        (self.root / ".opds-auth.sha256").write_text(hashlib.sha256(header.encode()).hexdigest())
        srv = s.ThreadingHTTPServer(("127.0.0.1",0),s.Handler)
        self.addCleanup(srv.server_close)
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        self.addCleanup(srv.shutdown)
        def get(path, auth=header, method="GET"):
            req = Request(f"http://127.0.0.1:{srv.server_port}"+path, method=method, headers={"Authorization":auth})
            with urlopen(req,timeout=5) as r:
                return r.read()
        for path in ("/opds", "/opds/file/"+name):
            for method in ("HEAD","GET"):
                with self.assertRaises(HTTPError) as err:
                    get(path,"",method)
                self.assertEqual(err.exception.code,401)
            self.assertEqual(get(path,method="HEAD"),b"")
        self.assertEqual(get("/opds/file/"+name),data)
        self.assertEqual(len(json.loads(get("/opds?query=book"))["publications"]),1)
        self.assertFalse(json.loads(get("/opds?query=missing"))["publications"])
        for path in ("/opds/../other","/opds/file/0000000000000000.pdf","/studio/state"):
            with self.assertRaises(HTTPError):
                get(path)

    def test_books_shortcut_round_trip(self):
        """Use the actual touch target on a full sidebar in both orientations."""
        library.BOOKS.mkdir()
        edition = "Test edition - 00000000000000ac.pdf"
        (library.BOOKS / edition).write_bytes(b"%PDF-example")
        tabs = ["weather", "lyrics", "today", "habits", "calendar", "note", "todo", "books"]
        s.CFG.update(s.clean_settings({"screens": tabs}))
        srv = s.ThreadingHTTPServer(("127.0.0.1", 0), s.Handler)
        self.addCleanup(srv.server_close)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)

        def get(path):
            req = Request(f"http://127.0.0.1:{srv.server_port}" + path,
                          headers={"access-token": "example", "X-Books": "-"})
            with urlopen(req, timeout=5) as response:
                return json.load(response)

        for angle in (90, 270):
            s.CFG["rotation"] = angle
            s.S.update(pin="note", books_query="old search", books_shelf="local", books_page=9)
            zones = get("/api/display")["zones"]
            self.assertEqual([z["screen"] for z in zones if z["a"] == "show"], tabs)
            x, y = (0.94, 0.94) if angle == 90 else (0.06, 0.06)
            hit, = [z for z in zones if z["x"] <= x < z["x"]+z["w"] and z["y"] <= y < z["y"]+z["h"]]
            self.assertEqual(hit["screen"], "books")
            self.assertTrue(get(f'/kindle/act?a={hit["a"]}&screen={hit["screen"]}')["ok"])
            opened = get("/api/display")
            self.assertEqual(s.S["last_screen"], "books")
            self.assertEqual([z["name"] for z in opened["zones"] if z["a"] == "book_open"], [edition])
