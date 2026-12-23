"""The AI Reader screen. The paired Kindle handles every Reader action.

Rows show what is waiting: the open book, the top headline, the cards due and the
first opportunity. No book text, answers or card questions go into a frame.
"""
import http.client
import math

import reader_bridge
from scout_screen import _day


def _ask(d, x, y, font):
    # A speech balloon with a tail at the lower left.
    d.rounded_rectangle((x-29, y-26, x+29, y+18), radius=12, fill=0)
    d.polygon([(x-13, y+15), (x-18, y+30), (x+3, y+16)], fill=0)
    d.text((x, y-4), "?", fill=255, font=font(34, "Bold"), anchor="mm")


def _claude(d, x, y, font):
    # A sunburst: twelve rays of alternating length around the centre.
    for i in range(12):
        a = math.pi * i / 6
        r = 27 if i % 2 == 0 else 21
        d.line((x + 5*math.cos(a), y + 5*math.sin(a), x + r*math.cos(a), y + r*math.sin(a)), fill=0, width=5)


def _memory(d, x, y, font):
    # An open spread with a black ribbon marking the earlier page.
    for side in (-1, 1):
        d.line([(x, y-17), (x+side*12, y-21), (x+side*29, y-21),
                (x+side*29, y+18), (x+side*12, y+18), (x, y+22), (x, y-17)],
               width=3, fill=0, joint="curve")
    d.polygon([(x-21, y-21), (x-21, y+1), (x-15, y-4), (x-9, y+1), (x-9, y-20)], fill=0)
    for dy in (-10, -2, 6):
        d.line((x+8, y+dy, x+22, y+dy-1), fill=0, width=3)


def _paper(d, x, y, font):
    # Folded broadsheet with a masthead, lead photo and columns.
    d.rounded_rectangle((x-28, y-14, x+28, y+23), radius=6, outline=0, width=3)
    d.rectangle((x-28, y-23, x+19, y+15), fill=255, outline=0, width=3)
    d.rectangle((x-25, y+12, x+16, y+19), fill=255)
    d.line((x+18, y+13, x+18, y+18, x+21, y+22), fill=0, width=3)
    d.rectangle((x-21, y-16, x+12, y-12), fill=0)
    d.rectangle((x-21, y-6, x-8, y+7), fill=0)
    for dy in (-6, 0, 6):
        d.line((x-2, y+dy, x+12, y+dy), fill=0, width=2)
    d.line((x-21, y+13, x+12, y+13), fill=0, width=2)


def _revision(d, x, y, font):
    # Stacked flashcards and a tick on the front.
    for offset in (0, 8):
        d.rounded_rectangle((x-29+offset, y-23+offset, x+21+offset, y+15+offset),
                            radius=5, fill=255, outline=0, width=3)
    d.line((x-7, y+4, x+1, y+12, x+16, y-4), fill=0, width=5, joint="curve")


def _scout(d, x, y, font):
    # A compass: ring, north-south needle with a filled north half.
    d.ellipse((x-27, y-27, x+27, y+27), outline=0, width=3)
    for a, b in ((x, y-23), (x, y+23), (x-23, y), (x+23, y)):
        d.line((a, b, a + (x-a)//6, b + (y-b)//6), fill=0, width=3)
    d.polygon([(x, y-19), (x-7, y), (x+7, y)], fill=0)
    d.polygon([(x, y+19), (x-7, y), (x+7, y)], outline=0, fill=255)
    d.ellipse((x-3, y-3, x+3, y+3), fill=0)


TOOLS = (
    ("reader_claude", "Ask Claude", "Type any question. Claude can search the web.", _claude),
    ("reader_ask", "Ask AI", "Explain a passage in simple English or Hindi.", _ask),
    ("reader_memory", "Book memory", "Ask about earlier pages in the open book.", _memory),
    ("reader_paper", "The Aviato Daily", "Read the news Aviato picked for you overnight.", _paper),
    ("reader_revision", "Daily revision", "Review flashcards from what you’ve read.", _revision),
    ("reader_scout", "Opportunities", "Ideas, jobs, tools and reads found this morning.", _scout),
)
# Opportunities is drawn by the dashboard itself (scout_screen.py), so its row is a
# plain server action. The other tools work on the open book and run in the plugin.
SERVER_ROWS = {"reader_scout": {"a": "scout_page", "p": 0}}
# Rows below the header (y 56-600): six tools at 90 px each
TOP, ROW = 101, 90


# The Daily's lengths, as buttons on its row. A tap on the row uses the last one.
LENGTHS = (("5 min", "5"), ("15 min", "15"), ("Deep", "deep"))


def fetch():
    """What Aviato Reader has waiting, or {} so the rows fall back to their descriptions."""
    try:
        # Short timeout: drawing holds the dashboard lock
        data, status = reader_bridge.forward({"path": "/api/koreader/today"}, timeout=2)
        return data if status == 200 else {}
    except (OSError, ValueError, http.client.HTTPException):
        return {}


def details(waiting, book, today):
    """The second line of each row that has something live to say."""
    live = {}
    if book:
        name = book.split(":")[0].strip()  # no subtitle: the row is one line
        live["reader_ask"] = "This page of " + name
        live["reader_memory"] = "Earlier pages of " + name
    paper = waiting.get("paper")
    if paper:
        # Before 6 AM the newest paper is still yesterday's, so say which day it is
        day = "" if paper["date"] == today else _day(paper["date"]) + " · "
        live["reader_paper"] = day + paper["headline"]
    due = waiting.get("due")
    if isinstance(due, int):
        live["reader_revision"] = f"{due} card{'' if due == 1 else 's'} due today" if due else "Nothing due. New cards arrive overnight."
    if waiting.get("pick"):
        live["reader_scout"] = waiting["pick"]
    return live


def draw(c, font, fit, waiting=None, book=None, today=""):
    d = c.d
    live = details(waiting or {}, book, today)
    c.chip((315, 6, 430, 51), "Books", False, 18, a="show", screen="books")
    title, description = font(30, "SemiBold"), font(21)
    for i, (action, label, detail, icon) in enumerate(TOOLS):
        y = TOP + i * ROW
        if i:
            d.line((108, y-ROW//2, 784, y-ROW//2), fill=130, width=1)
        icon(d, 157, y, font)
        d.text((222, y-18), label, font=title, fill=0, anchor="lm")
        d.text((222, y+20), fit(d, live.get(action, detail), description, 505), font=description, fill=0 if action in live else 40, anchor="lm")
        if action == "reader_memory":
            c.chip((535, y-41, 736, y+1), "Ask my library", False, 19, a="reader_library")
        if action == "reader_paper":
            for n, (name, length) in enumerate(LENGTHS):
                x = 498 + n*80
                c.chip((x, y-40, x+76, y-1), name, False, 17, a=action, length=length)
        d.line((748, y-10, 759, y, 748, y+10), width=4, fill=0, joint="curve")
        c.zone((98, y-ROW//2+1, 799, y+ROW//2-1), **SERVER_ROWS.get(action, {"a": action}))
    return c.finish()
