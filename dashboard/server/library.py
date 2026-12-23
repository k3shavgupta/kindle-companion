"""Read-only OPDS 2.0 feed for KOReader. No directory or arbitrary path access."""
from functools import lru_cache
from pathlib import Path
import hashlib
import hmac
import json
import os
import re
import shutil
from urllib.parse import urlencode
from xml.etree import ElementTree as ET
import zipfile

ROOT = Path.home() / "kindle-library"
BOOKS = ROOT / "Apple Books"
TYPES = {".epub": "application/epub+zip", ".pdf": "application/pdf"}
FEED = "application/opds+json"
ID = re.compile(r"(.+) - ([a-f0-9]{16})(\.epub|\.pdf)")


@lru_cache(maxsize=1024)
def metadata(path, modified, size):
    title, key, ext = ID.fullmatch(path.name).groups()
    author = ""
    if ext == ".epub":
        try:
            with zipfile.ZipFile(path) as z:
                def xml(name):
                    if z.getinfo(name).file_size > 4_000_000:
                        raise ValueError("Oversized manifest")
                    return ET.fromstring(z.read(name))
                opf = xml("META-INF/container.xml").find(".//{*}rootfile")
                meta = xml(opf.attrib["full-path"]).find(".//{*}metadata")
                title = meta.findtext("{*}title") or title
                author = ", ".join("".join(n.itertext()) for n in meta.findall("{*}creator"))
        except (OSError, KeyError, AttributeError, ValueError, ET.ParseError, zipfile.BadZipFile):
            pass  # filenames still work for books with incomplete metadata
    description = {"title": " ".join(title.split())[:240], "identifier": "urn:aviato:" + key}
    if author.strip():
        description["author"] = {"name": " ".join(author.split())[:180]}
    link = {"rel": "http://opds-spec.org/acquisition", "type": TYPES[ext],
            "href": "/opds/file/" + key + ext, "length": size}
    return {"metadata": description, "links": [link]}


def inventory():
    files = {}
    if BOOKS.is_dir() and not BOOKS.is_symlink():
        for path in BOOKS.iterdir():
            match = ID.fullmatch(path.name)
            if match and not path.is_symlink() and path.is_file():
                files["/opds/file/" + match[2] + match[3]] = path
    return files


def current_title(device_books):
    """Title of the book open on the Kindle (or last read), if it came from this library."""
    key = (device_books or "-").split(",")[0]
    for path in inventory().values():
        if ID.fullmatch(path.name)[2] == key:
            stat = path.stat()
            return metadata(path, stat.st_mtime_ns, stat.st_size)["metadata"]["title"]
    return None


def feed(files, query):
    pubs = []
    for path in files.values():
        stat = path.stat()
        item = metadata(path, stat.st_mtime_ns, stat.st_size)
        m = item["metadata"]
        if query.casefold() in (m["title"] + " " + m.get("author", {}).get("name", "")).casefold():
            pubs.append(item)
    pubs.sort(key=lambda p: p["metadata"]["title"].casefold())
    return {
        "metadata": {"title": "Aviato · " + str(len(pubs)) + " books", "numberOfItems": len(pubs)},
        "links": [{"rel": "self", "href": "/opds" + ("?" + urlencode({"query": query}) if query else ""), "type": FEED},
                  {"rel": "search", "href": "/opds?query={searchTerms}", "type": FEED}],
        "publications": pubs,
    }


def serve(request, path, q):
    # Only a digest of the independent, random reader credential lives on Aviato.
    try:
        expected = (ROOT / ".opds-auth.sha256").read_text("ascii").strip()
    except OSError:
        return request.send_error(404)
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Basic ") or not hmac.compare_digest(
            hashlib.sha256(auth.encode("latin1")).hexdigest(), expected):
        request.send_response(401)
        request.send_header("WWW-Authenticate", 'Basic realm="Aviato Books"')
        request.send_header("Content-Length", "0")
        request.end_headers()
        return
    files = inventory()
    if path in ("/opds", "/opds/"):
        payload = json.dumps(feed(files, q.get("query", "")[:160]), ensure_ascii=False).encode()
        request.send_response(200)
        request.send_header("Content-Type", FEED)
        request.send_header("Cache-Control", "private, no-store")
        request.send_header("Content-Length", str(len(payload)))
        request.end_headers()
        if request.command == "GET":
            request.wfile.write(payload)
    elif path in files:
        book = files[path]
        with os.fdopen(os.open(book, os.O_RDONLY | os.O_NOFOLLOW), "rb") as src:
            request.send_response(200)
            request.send_header("Content-Type", TYPES[book.suffix])
            request.send_header("Content-Length", str(os.fstat(src.fileno()).st_size))
            request.send_header("Cache-Control", "private, no-store")
            request.send_header("X-Content-Type-Options", "nosniff")
            request.end_headers()
            if request.command == "GET":
                shutil.copyfileobj(src, request.wfile, 128 * 1024)
    else:
        request.send_error(404)


PAGE_SIZE = 4
ROW_HEIGHT = 400 // PAGE_SIZE


def title_lines(d, title, face, width, fit):
    """Keep short titles on one line and give long ones a second line."""
    if d.textlength(title, font=face) <= width:
        return [title]
    words = title.split()
    # Prefer a break at the subtitle, then the most balanced break that fits.
    choices = []
    for i in range(1, len(words)):
        first = " ".join(words[:i])
        w1 = d.textlength(first, font=face)
        if w1 > width:
            break
        second = " ".join(words[i:])
        w2 = d.textlength(second, font=face)
        choices.append((w2 > width, w2 > width or not first.endswith(":"),
                        abs(w1-w2), first, second))
    if not choices:
        return [fit(d, title, face, width)]
    _, _, _, first, second = min(choices)
    return [first, fit(d, second, face, width)]


def select(state, query="", shelf="all", page=0):
    state.update(books_query=query, books_shelf=shelf, books_page=page)


def tap(state, q):
    action = q["a"]
    query = state.get("books_query", "")
    shelf = state.get("books_shelf", "all")
    if action == "books_search":
        select(state, " ".join(q.get("text", "").split())[:160], shelf)
    elif action == "books_shelf" and q.get("shelf") in ("all", "local"):
        select(state, query, q["shelf"])
    elif action == "books_page" and re.fullmatch(r"[0-9]{1,6}", str(q.get("page", ""))):
        select(state, query, shelf, int(q["page"]))
    else:
        return False
    state["pin"] = "books"
    return True


def draw(c, state, device_books, font, fit, reading_tools=False):
    """Render the authenticated catalog. Only KOReader handles the actual book tap."""
    d = c.d
    if device_books is None:
        d.text((446, 258), "Restart KOReader to open Books", font=font(26, "SemiBold"), fill=0, anchor="mm")
        d.text((446, 310), "Then start the dashboard and tap Books again.", font=font(20), fill=0, anchor="mm")
        return c.finish()

    has_books_tab = any(z.get("screen") == "books" for z in c.zones)
    if reading_tools:
        c.chip((211, 6, 355, 51), "AI Reader", True, 18, a="show", screen="reader")
        hint = "Hold Books for OPDS"
        if has_books_tab and d.textlength(hint, font=font(16, "Medium")) <= c.header_right - 377:
            d.text((367, 29), hint, font=font(16, "Medium"), fill=45, anchor="lm")
    else:
        hint = "Aviato  ·  Hold Books for OPDS" if has_books_tab else "Aviato"
        d.text((c.title_end + 16, 20), hint, font=font(17, "Medium"), fill=45)

    # The first field is the current/last book. Only opaque edition IDs, never
    # paths or reading positions, are sent by the plugin or used for sorting.
    recent, *ids = device_books.split(",")
    downloaded = set(ids)
    query = state.get("books_query", "")
    local = state.get("books_shelf") == "local"
    files = inventory()
    pubs = feed(files, query)["publications"]

    def key(pub):
        return pub["metadata"]["identifier"].split(":")[-1]

    saved = [p for p in pubs if key(p) in downloaded]
    c.chip((108, 69, 254, 116), f"All books  {len(pubs)}", not local, 18, a="books_shelf", shelf="all")
    c.chip((264, 69, 427, 116), f"On Kindle  {len(saved)}", local, 18, a="books_shelf", shelf="local")
    end = 700 if query else 784
    d.rounded_rectangle((441, 69, end, 116), radius=9, outline=0, width=2)
    d.ellipse((457, 81, 474, 98), outline=0, width=2)
    d.line((472, 96, 480, 104), fill=0, width=3)
    f = font(19)
    d.text((493, 92), fit(d, query or "Search by title or author", f, end-505), font=f, fill=0, anchor="lm")
    c.zone((441, 64, end, 121), a="input", act="books_search", prompt="Search by title or author")
    if query:
        c.chip((708, 70, 784, 115), "Clear", False, 17, a="books_search")

    rows = saved if local else pubs
    rows.sort(key=lambda p: key(p) != recent)
    pages = max(1, (len(rows) + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(state.get("books_page", 0), pages - 1)
    start = page * PAGE_SIZE
    if not rows:
        if query:
            title, hint = "No matching books", "Clear the search or try another title or author."
        elif local:
            title, hint = "No downloads yet", "Choose All books and tap a title to save it here."
        else:
            title, hint = "Your library is empty", "Add some with scripts/add_books.py on your computer."
        d.text((446, 291), title, font=font(26, "SemiBold"), fill=0, anchor="mm")
        d.text((446, 335), hint, font=font(19), fill=0, anchor="mm")

    d.line((108, 129, 784, 129), fill=0, width=2)
    title, detail = font(23, "SemiBold"), font(18, "Medium")
    for i, pub in enumerate(rows[start:start+PAGE_SIZE]):
        meta, link = pub["metadata"], pub["links"][0]
        path = files[link["href"]]
        y = 130 + i * ROW_HEIGHT
        mid = y + ROW_HEIGHT // 2
        on_device = key(pub) in downloaded
        resume = on_device and key(pub) == recent
        if resume:
            d.polygon([(114, mid-16), (134, mid-16), (134, mid+16), (124, mid+8), (114, mid+16)], fill=0)
        else:
            d.text((124, mid), f"{start+i+1:02}", font=font(17, mono=True), fill=60, anchor="mm")

        # Give titles two lines when needed. Keep the author's name prominent
        # and reserve the right edge for the action, even with a long subtitle.
        lines = title_lines(d, meta["title"], title, 504, fit)
        top = mid - 15 if len(lines) == 1 else mid - 28
        for n, line in enumerate(lines):
            d.text((150, top + n*26), line, font=title, anchor="lm", fill=0)
        author = meta.get("author", {}).get("name")
        size = link["length"]
        amount = f"{size/1048576:.1f} MB" if size >= 1048576 else f"{max(1, size//1024)} KB"
        info = "  ·  ".join(x for x in (author, path.suffix[1:].upper(), amount) if x)
        d.text((150, top + 26*len(lines) + 4), fit(d, info, detail, 504), font=detail, anchor="lm", fill=40)
        if on_device:
            c.chip((672, mid-24, 784, mid+24), "Resume" if resume else "Open", True, 19)
        else:
            d.text((718, mid), "Read", font=font(20, "SemiBold"), fill=0, anchor="mm")
            d.line((759, mid-8, 767, mid, 759, mid+8), fill=0, width=3)
        d.line((108, y+ROW_HEIGHT-1, 784, y+ROW_HEIGHT-1), fill=145, width=1)
        c.zone((100, y, 800, y+ROW_HEIGHT), a="book_open", name=path.name, size=size)

    if page:
        c.chip((108, 541, 254, 590), "Previous", False, 18, a="books_page", page=page-1)
    if page+1 < pages:
        c.chip((638, 541, 784, 590), "Next", False, 18, a="books_page", page=page+1)
    if rows:
        label = f"Page {page+1} of {pages}" if pages > 1 else "Tap a book to read"
        d.text((446, 565), label, font=font(18, "Medium"), fill=0, anchor="mm")
    return c.finish()
