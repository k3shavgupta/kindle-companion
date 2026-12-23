"""Opportunities: today's picks from the Aviato scout, drawn as a dashboard screen.

The picks come from Aviato Reader's /api/scout over loopback, with the same
token the reader bridge uses. The dashboard draws them itself, so the screen
needs no KOReader plugin code: a tap only sends a plain /kindle/act action.
"""
import http.client
import json
import time

import reader_bridge

PER_PAGE = 3  # large enough to read at arm's length
CACHE_S = 600  # the scout runs once a day at 04:00, so 10 minutes is fresh enough
KINDS = {"idea": "BUSINESS IDEA", "job": "JOB OR GIG", "tool": "TOOL TO TRY", "learn": "WORTH LEARNING"}
# Layout inside the 800x600 landscape canvas (content x 108-784, header ends at y 56)
TOP, BLOCK, FOOT = 65, 161, 548
_cache = {"at": 0.0, "data": None}


def fetch(clock=time.monotonic):
    """Return (data, error). Stale picks beat an error, so a failed refresh keeps them."""
    if _cache["data"] and clock() - _cache["at"] < CACHE_S:
        return _cache["data"], None
    try:
        token = reader_bridge.TOKEN.read_text(encoding="ascii").strip()
        conn = http.client.HTTPConnection("127.0.0.1", 8080, timeout=4)  # short: drawing holds the dashboard lock
        try:
            conn.request("GET", "/api/scout", headers={"Authorization": "Bearer " + token})
            resp = conn.getresponse()
            status, raw = resp.status, resp.read(512001)
        finally:
            conn.close()
        data = json.loads(raw)
        if status == 200 and isinstance(data, dict) and isinstance(data.get("picks"), list) and data["picks"]:
            _cache.update(at=clock(), data=data)
            return data, None
        # 404 carries a friendly reason ("searching now" or "no picks yet")
        error = data.get("error") if isinstance(data, dict) else None
    except (OSError, ValueError, http.client.HTTPException):
        error = None
    return _cache["data"], (None if _cache["data"] else (error or "Aviato Reader is unavailable. Try again soon."))


def tap(S, q):
    # scout_page taps: remember the page and pin this screen for the next fetch
    if q.get("a") != "scout_page" or not str(q.get("p", "")).isdigit():
        return False
    S["scout_page"] = int(q["p"])
    S["pin"] = "scout"
    return True


def _day(iso):
    # "2026-12-23" -> "23 Dec"; anything else is shown as given
    try:
        return time.strftime("%d %b", time.strptime(iso, "%Y-%m-%d")).lstrip("0")
    except (TypeError, ValueError):
        return str(iso or "")


def draw(c, S, F, fit, wrap, cx, cr):
    d = c.d
    data, error = fetch()
    if error:
        d.text((cx, 150), "No opportunities to show", font=F(26, "SemiBold"), fill=0)
        for i, line in enumerate(wrap(d, error, F(20), cr - cx, 3)):
            d.text((cx, 200 + i * 28), line, font=F(20), fill=40)
        c.chip((cx, 320, cx + 170, 368), "Try again", True, 20, a="scout_page", p=0)
        return c.finish()

    picks = data["picks"]
    pages = (len(picks) + PER_PAGE - 1) // PER_PAGE
    page = min(S.get("scout_page", 0), pages - 1)
    width = cr - cx
    tag, src, title, body, step = F(17, "SemiBold"), F(17), F(26, "SemiBold"), F(20), F(20, "SemiBold")
    for i, p in enumerate(picks[page * PER_PAGE:(page + 1) * PER_PAGE]):
        y = TOP + i * BLOCK
        if i:
            d.line((cx, y - 6, cr, y - 6), fill=145, width=1)
        label = KINDS.get(p.get("kind"), "PICK")
        d.text((cx, y), label, font=tag, fill=40)
        after = cx + d.textlength(label, font=tag)
        due = f"Due {_day(p['deadline'])}" if p.get("deadline") else ""
        right = cr - (d.textlength(due, font=tag) + 12 if due else 0)
        if p.get("source"):
            d.text((after, y), fit(d, " · " + p["source"], src, right - after), font=src, fill=40)
        if due:
            d.text((cr, y), due, font=tag, fill=0, anchor="ra")
        d.text((cx, y + 20), fit(d, p.get("title", ""), title, width), font=title, fill=0)
        # Four lines shared by the summary (up to three) and the next step
        action = "Next: " + p["action"] if p.get("action") else ""
        rows = [(line, body) for line in wrap(d, p.get("summary", ""), body, width, 3 if action else 4)]
        if action:
            rows += [(line, step) for line in wrap(d, action, step, width, 4 - len(rows))]
        for k, (line, face) in enumerate(rows):
            d.text((cx, y + 51 + k * 24), line, font=face, fill=0)

    d.line((cx, FOOT - 4, cr, FOOT - 4), fill=0, width=2)
    note = f"Found by AI on {_day(data.get('date'))} · check before acting"
    if pages > 1:
        nxt = (page + 1) % pages
        c.chip((cr - 140, FOOT + 4, cr, FOOT + 46), "Next page" if nxt else "First page", True, 17, a="scout_page", p=nxt)
        d.text((cr - 156, FOOT + 25), f"{page + 1} / {pages}", font=F(17, "SemiBold"), fill=0, anchor="rm")
        # Tapping anywhere on the picks also turns the page (zones added first win).
        c.zone((cx - 15, 57, 799, FOOT - 5), a="scout_page", p=nxt)
        note_w = cr - 210 - cx
    else:
        note_w = width
    d.text((cx, FOOT + 25), fit(d, note, F(17), note_w), font=F(17), fill=40, anchor="lm")
    return c.finish()
