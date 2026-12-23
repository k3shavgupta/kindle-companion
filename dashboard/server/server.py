"""Kindle dashboard server: a tiny TRMNL-compatible server that draws its own e-ink screens.

Runs on any computer or an Android phone (Termux). Needs Python 3.9+ and Pillow.
  GET  /api/display          the TRMNL endpoint the Kindle plugin calls
  GET  /img/<name>.png       rendered screens
  GET  /kindle/act?...       taps from the Kindle (tick a task or habit, switch screen, controls)
  GET  /studio?k=<token>     the website: pick screens, edit settings, preview, controls, photos
"""
import base64, hashlib, io, ipaddress, json, os, random, re, secrets, sys, threading, time, urllib.parse, urllib.request
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps
import habits
import library
import reader_bridge
import reader_screen
import scout_screen
import todo
import quotes

HERE = os.path.dirname(os.path.abspath(__file__))
CFG_PATH = os.path.join(HERE, "config.json")
STATE_PATH = os.path.join(HERE, "state.json")
IMG_DIR = os.path.join(HERE, "images")
PHOTO_DIR = os.path.join(HERE, "photos")
CATALOG = os.path.join(HERE, "..", "catalog", "trmnl_plugins.json")
for p in (IMG_DIR, PHOTO_DIR):
    os.makedirs(p, exist_ok=True)
LOCK = threading.RLock()

DEFAULT_CFG = {
    "port": 8787, "device_key": "", "studio_token": "",
    "screens": ["today", "calendar", "habits", "days", "weather", "books"],
    "rotation": 90, "refresh_seconds": 1800, "quiet_hours": [23, 7], "refresh_times": [7, 13, 19],
    "city": "", "lat": None, "lon": None,
    "calendars": [], "week_hours": [8, 23],
    "habits": [{"name": "Workout"}, {"name": "Read 10 min"}, {"name": "Walk 6K steps"}],
    "countdown": {"title": "Days left", "start": "", "end": "", "note": ""},
    "note": {"title": "Note", "text": "Write anything here from the studio website."},
}


def load_json(path, default):
    try:
        return json.load(open(path))
    except Exception:
        return default


CFG = {**DEFAULT_CFG, **load_json(CFG_PATH, {})}
if not CFG["device_key"]:
    CFG["device_key"] = secrets.token_urlsafe(16)
if not CFG["studio_token"]:
    CFG["studio_token"] = secrets.token_urlsafe(9)
S = load_json(STATE_PATH, {})
for k, v in {"pin": None, "idx": -1, "tasks": [], "habit_log": {}, "events": [], "weather": {}, "news": [],
             "quote": {}, "photo_i": 0, "next_id": 1}.items():
    S.setdefault(k, v)


def save_cfg():
    with LOCK:
        tmp = CFG_PATH + ".tmp"
        with open(tmp, "w") as f:
            json.dump(CFG, f, indent=2)
        os.chmod(tmp, 0o600)
        os.replace(tmp, CFG_PATH)


def save():
    with LOCK:
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w") as f:
            json.dump(S, f, indent=1)
        os.replace(tmp, STATE_PATH)


def now():
    return datetime.now().astimezone()


def today():
    return now().date()


# ---------------------------------------------------------------- data
def http_get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": "kindle-trmnl/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def geocode(city):
    q = urllib.parse.quote(city)
    r = json.loads(http_get(f"https://geocoding-api.open-meteo.com/v1/search?name={q}&count=1"))
    hit = (r.get("results") or [None])[0]
    return (hit["latitude"], hit["longitude"], f"{hit['name']}, {hit.get('country_code', '')}") if hit else (None, None, city)


def weather_location():
    return [CFG.get("lat"), CFG.get("lon")]


def air_city():
    name, _, country = (CFG.get("city") or "").partition(",")
    if country.strip().casefold() in ("", "in", "india"):
        return name.strip().casefold()


def fetch_air():
    """Keep the city, category and observation time from the same CPCB report."""
    with LOCK:
        location, city = weather_location(), air_city()
    if None in location or not city:
        return
    url = "https://cpcb.gov.in/backend/api/air-quality/marquee-data"
    records = json.loads(http_get(url, timeout=10)).get("data") or []
    matches = [r for r in records if (r.get("city_name") or "").strip().casefold() == city]
    if len(matches) != 1:
        return
    row = matches[0]
    value, category = row.get("aqi_value"), row.get("severity_remark")
    if type(value) is not int or not 0 <= value <= 500 or category not in (
            "Good", "Satisfactory", "Moderate", "Poor", "Very Poor", "Severe"):
        return
    try:
        observed = datetime.fromisoformat((row.get("aqi_pollutant_time") or "").replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return
    if not observed.tzinfo or not -900 <= (now() - observed).total_seconds() <= 3 * 3600:
        return
    stamp = observed.timestamp()
    with LOCK:
        if (location, city) != (weather_location(), air_city()):
            return
        old = S.get("air") or {}
        if air_reading(now())[0] != "—" and old["time"] > stamp:
            return
        S["air"] = {"source": "CPCB", "city": city, "location": location, "value": value,
                    "category": category, "time": stamp}


def fetch_weather():
    with LOCK:
        location = weather_location()
    if None in location:
        return
    url = (f"https://api.open-meteo.com/v1/forecast?latitude={location[0]}&longitude={location[1]}"
           "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m,is_day"
           "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset"
           "&timezone=auto&forecast_days=5")
    w = json.loads(http_get(url))
    with LOCK:
        if location == weather_location() and w.get("current"):
            S["weather"] = {"now": w["current"], "daily": w.get("daily") or {}, "at": now().isoformat(),
                            "location": location, "offset": w.get("utc_offset_seconds")}


def fetch_news():
    if "news" not in CFG["screens"]:
        return
    ids = json.loads(http_get("https://hacker-news.firebaseio.com/v0/topstories.json"))[:10]
    items = []
    for i in ids:
        it = json.loads(http_get(f"https://hacker-news.firebaseio.com/v0/item/{i}.json"))
        items.append({"t": it.get("title", ""), "p": it.get("score", 0), "c": it.get("descendants", 0),
                      "u": urllib.parse.urlparse(it.get("url", "")).netloc.replace("www.", "")})
    with LOCK:
        S["news"] = items


def fetch_instagram():
    """Optional: followers from the official Instagram API. config.json: "instagram": {"token": "...", "user_id": "..."}."""
    ig = CFG.get("instagram") or {}
    tok = ig.get("token")
    if not tok:
        return
    if tok.startswith("IG"):  # Instagram Login token
        url = f"https://graph.instagram.com/v21.0/me?fields=username,followers_count&access_token={tok}"
    else:  # Facebook Login (business) token + Instagram user id
        url = f"https://graph.facebook.com/v23.0/{ig.get('user_id')}?fields=username,followers_count&access_token={tok}"
    me = json.loads(http_get(url))
    with LOCK:
        S["ig"] = {"followers": me["followers_count"], "username": me.get("username", ""), "at": now().isoformat()}
        S.setdefault("ig_hist", {})[today().isoformat()] = me["followers_count"]


def fetch_youtube():
    """Optional: public subscriber count from the channel page (no login). config.json: "youtube_handle": "name"."""
    h = (CFG.get("youtube_handle") or "").lstrip("@")
    if not h:
        return
    req = urllib.request.Request(f"https://www.youtube.com/@{h}", headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "en"})
    page = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "replace")
    m = re.search(r'"([\d.,]+)\s*(K|M|thousand|million)? subscribers', page)
    if m:
        mult = {None: 1, "K": 1e3, "thousand": 1e3, "M": 1e6, "million": 1e6}[m.group(2)]
        n = int(float(m.group(1).replace(",", "")) * mult)
        with LOCK:
            S["yt"] = {"subs": n, "at": now().isoformat()}
            S.setdefault("yt_hist", {})[today().isoformat()] = n


def fetch_quote():
    if "quote" not in CFG["screens"]:
        return
    if S.get("quote", {}).get("d") == today().isoformat():
        return
    # Curated list (quotes.py): one per day, every quote shown once before repeats
    S["quote"] = quotes.for_day(today())


def _ics_time(val, params):
    tz = None
    for p in params:
        if p.startswith("TZID="):
            try:
                from zoneinfo import ZoneInfo
                tz = ZoneInfo(p[5:])
            except Exception:
                tz = None
    local = now().tzinfo
    if len(val) == 8:
        return datetime.strptime(val, "%Y%m%d").replace(tzinfo=local), True
    if val.endswith("Z"):
        return datetime.strptime(val, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).astimezone(local), False
    return datetime.strptime(val[:15], "%Y%m%dT%H%M%S").replace(tzinfo=tz or local).astimezone(local), False


def events_from(url, calname):
    text = http_get(url, timeout=30).replace("\r\n ", "").replace("\n ", "")
    tdy, out = today(), []
    for block in text.split("BEGIN:VEVENT")[1:]:
        ev = {}
        for line in block.splitlines():
            if ":" in line:
                key, val = line.split(":", 1)
                name, *params = key.split(";")
                ev[name] = (val.strip(), params)
        if "DTSTART" not in ev or "SUMMARY" not in ev:
            continue
        try:
            start, allday = _ics_time(*ev["DTSTART"])
            end = _ics_time(*ev["DTEND"])[0] if "DTEND" in ev else start + timedelta(hours=1)
        except ValueError:
            continue
        dur = 0 if allday else max(15, int((end - start).total_seconds() // 60))
        rrule = ev.get("RRULE", ("", []))[0]
        for off in range(-7, 9):
            day = tdy + timedelta(days=off)
            hit = start.date() == day
            if not hit and rrule and start.date() <= day:  # daily / weekly repeats
                until = re.search(r"UNTIL=(\d{8})", rrule)
                if not until or datetime.strptime(until.group(1), "%Y%m%d").date() >= day:
                    if "FREQ=DAILY" in rrule:
                        hit = True
                    elif "FREQ=WEEKLY" in rrule:
                        days = re.search(r"BYDAY=([A-Z,]+)", rrule)
                        wd = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"][day.weekday()]
                        hit = wd in days.group(1).split(",") if days else start.weekday() == day.weekday()
            if hit:
                out.append({"d": day.isoformat(), "t": "all day" if allday else start.strftime("%H:%M"),
                            "m": None if allday else start.hour * 60 + start.minute, "len": dur, "cal": calname,
                            "s": ev["SUMMARY"][0].replace("\\,", ",")[:70],
                            "k": day.isoformat() + ("00:00" if allday else start.strftime("%H:%M"))})
    return out


def fetch_calendar():
    out = []
    for cal in CFG.get("calendars", []):
        if cal.get("url") and cal.get("on", True):
            try:
                out += events_from(cal["url"], cal.get("name", "Calendar"))
            except Exception as e:
                print("calendar", cal.get("name"), "failed:", e, flush=True)
    out.sort(key=lambda e: e["k"])
    with LOCK:
        S["events"] = out


def refresh_all():
    for fn in (fetch_calendar, fetch_weather, fetch_air, fetch_news, fetch_quote, fetch_instagram, fetch_youtube):
        try:
            fn()
        except Exception as e:
            print("refresh", fn.__name__, "failed:", type(e).__name__, flush=True)
    save()


def refresher():
    while True:
        refresh_all()
        time.sleep(30 * 60)


# ---------------------------------------------------------------- drawing helpers
LW, LH = 800, 600
SB = 92
MAX_SCREENS = 8
CX, CR = SB + 16, LW - 16
HEAD = 56
GREY, MID = 150, 110
_fonts = {}
FONT_SANS = os.path.join(HERE, "fonts", "IBMPlexSans.ttf")
FONT_MONO = os.path.join(HERE, "fonts", "IBMPlexMono-Bold.ttf")
LABELS = {"books": "Books", "todo": "To-do", "today": "Today", "calendar": "Calendar", "habits": "Habits", "days": "Days", "weather": "Weather", "lyrics": "Lyrics",
          "news": "News", "quote": "Quote", "note": "Note", "photo": "Photo", "stats": "Stats"}


def F(size, weight="Regular", mono=False):
    key = (size, weight, mono)
    if key not in _fonts:
        if mono:
            _fonts[key] = ImageFont.truetype(FONT_MONO, size)
        else:
            f = ImageFont.truetype(FONT_SANS, size)
            f.set_variation_by_name(weight.encode())
            _fonts[key] = f
    return _fonts[key]


def fit(d, text, f, maxw):
    text = str(text)
    if d.textlength(text, font=f) <= maxw:
        return text
    while text and d.textlength(text + "…", font=f) > maxw:
        text = text[:-1]
    return text.rstrip() + "…"


def wrap(d, text, f, width, max_lines=99):
    lines, line = [], ""
    for word in str(text).split():
        trial = (line + " " + word).strip()
        if d.textlength(trial, font=f) <= width:
            line = trial
            continue
        if line:
            lines.append(line)
        line = ""
        for ch in word:
            if d.textlength(line + ch, font=f) > width:
                lines.append(line)
                line = ch
            else:
                line += ch
    if line:
        lines.append(line)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        lines[-1] = fit(d, lines[-1] + "…", f, width)
    return lines or [""]


def flame(d, cx, cy, r, col):
    d.polygon([(cx, cy - r), (cx + r * .55, cy - r * .15), (cx + r * .7, cy + r * .35), (cx + r * .4, cy + r * .85),
               (cx, cy + r), (cx - r * .4, cy + r * .85), (cx - r * .7, cy + r * .35), (cx - r * .45, cy - r * .05),
               (cx - r * .2, cy + r * .1)], fill=col)


def hourglass(d, cx, cy, r, col):
    d.polygon([(cx - r * .6, cy - r), (cx + r * .6, cy - r), (cx, cy)], outline=col, width=2)
    d.polygon([(cx - r * .6, cy + r), (cx + r * .6, cy + r), (cx, cy)], fill=col)


def sun(d, cx, cy, r, col):
    d.ellipse((cx - r * .5, cy - r * .5, cx + r * .5, cy + r * .5), outline=col, width=3)
    for k in range(8):
        import math
        a = k * math.pi / 4
        d.line((cx + math.cos(a) * r * .72, cy + math.sin(a) * r * .72, cx + math.cos(a) * r, cy + math.sin(a) * r), fill=col, width=3)


def cloud(d, cx, cy, r, col, fill=False):
    for (dx, dy, rr) in ((-.45, .15, .42), (.05, -.15, .55), (.5, .15, .4)):
        box = (cx + dx * r - rr * r, cy + dy * r - rr * r, cx + dx * r + rr * r, cy + dy * r + rr * r)
        d.ellipse(box, fill=col if fill else 255, outline=col, width=3)
    d.rectangle((cx - r * .45, cy + r * .1, cx + r * .5, cy + r * .55), fill=col if fill else 255)
    d.line((cx - r * .85, cy + r * .56, cx + r * .9, cy + r * .56), fill=col, width=3)


def weather_icon(d, code, cx, cy, r, col=0):
    code = code or 0
    if code in (0, 1):
        sun(d, cx, cy, r, col)
    elif code in (2, 3, 45, 48):
        cloud(d, cx, cy, r, col)
    else:
        cloud(d, cx, cy - r * .2, r * .9, col)
        for k in (-.4, 0, .4):  # rain / snow strokes
            d.line((cx + k * r, cy + r * .6, cx + k * r - r * .15, cy + r * .95), fill=col, width=3)


WEATHER_WORDS = {0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Fog", 51: "Drizzle",
                 53: "Drizzle", 55: "Drizzle", 61: "Rain", 63: "Rain", 65: "Heavy rain", 71: "Snow", 73: "Snow",
                 75: "Heavy snow", 80: "Showers", 81: "Showers", 82: "Heavy showers", 95: "Thunderstorm", 96: "Storm", 99: "Storm"}


class Canvas:
    def __init__(self, active, title):
        self.im = Image.new("L", (LW, LH), 255)
        self.d = ImageDraw.Draw(self.im)
        self.zones, self.active = [], active
        self._sidebar()
        self._header(title)

    def zone(self, box, **action):
        x0, y0, x1, y1 = box
        self.zones.append({"x": x0 / LW, "y": y0 / LH, "w": (x1 - x0) / LW, "h": (y1 - y0) / LH, **action})

    def _sidebar(self):
        d = self.d
        nav = [s for s in CFG["screens"] if s in LABELS][:MAX_SCREENS]
        d.line((SB, 0, SB, LH), fill=0, width=3)
        back = bool(CFG.get("_back"))  # only the newer Kindle plugin knows this button
        bh = LH / max(1, len(nav) + back)
        for i, key in enumerate(nav):
            y0, y1 = int(i * bh), int((i + 1) * bh)
            on = key == self.active
            if on:
                d.rectangle((0, y0, SB - 2, y1), fill=0)
            col = 255 if on else 0
            middle = (y0 + y1) // 2
            icon(d, key, SB / 2, middle - 12, col)
            d.text((SB // 2, middle + 17), LABELS[key], font=F(16, "SemiBold"), anchor="mm", fill=col)
            if i and not on and nav[i-1] != self.active:
                d.line((8, y0, SB - 10, y0), fill=190, width=1)
            self.zone((0, y0, SB, y1), a="show", screen=key)
        if back:
            self._back_to_book(int(len(nav) * bh))

    def _back_to_book(self, y0):
        # Handled on the Kindle itself, so it works without Wi-Fi
        d, x, top = self.d, SB // 2, y0 + (LH - y0 - 50) // 2
        d.line((0, y0, SB, y0), fill=0, width=3)
        d.line((x - 15, top + 6, x + 15, top + 6), fill=0, width=3)
        d.line((x - 8, top - 1, x - 15, top + 6, x - 8, top + 13), fill=0, width=3, joint="curve")
        for i, word in enumerate(("Back to", "book")):
            d.text((x, top + 25 + i * 17), word, font=F(16, "SemiBold"), anchor="mm", fill=0)
        self.zone((0, y0, SB, LH), a="back")

    def _header(self, title):
        d = self.d
        heading = F(28, "SemiBold")
        x = CR
        bat = S.get("battery")
        if bat not in (None, "", "0"):
            pct = max(0, min(100, int(float(bat))))
            lab = f"{pct}%"
            x -= d.textlength(lab, font=F(17, "SemiBold"))
            d.text((x, 20), lab, font=F(17, "SemiBold"), fill=0)
            x -= 38
            d.rectangle((x, 22, x + 30, 38), outline=0, width=2)
            d.rectangle((x + 30, 27, x + 33, 33), fill=0)
            d.rectangle((x + 3, 25, x + 3 + int(24 * pct / 100), 35), fill=0)
            x -= 12
        if CFG.get("_reader_enabled") and self.active not in ("reader", "books"):
            self.chip((int(x) - 95, 7, int(x), 50), "AI Reader", True, 17, a="show", screen="reader")
            x -= 107
            right = now().strftime("%d %b · %H:%M")
        else:
            right = now().strftime("%a %d %b · %H:%M")
        x -= d.textlength(right, font=F(17, "Medium"))
        d.text((x, 20), right, font=F(17, "Medium"), fill=0)
        self.header_right = x
        title = fit(d, title, heading, x - CX - 18)
        d.text((CX, 29), title, font=heading, anchor="lm", fill=0)
        self.title_end = CX + d.textlength(title, font=heading)
        d.line((CX, HEAD, CR, HEAD), fill=0, width=2)

    def chip(self, box, label, on=False, size=15, **action):
        d = self.d
        d.rounded_rectangle(box, radius=(box[3] - box[1]) // 2, outline=0, width=2, fill=0 if on else 255)
        f = F(size, "SemiBold")
        d.text(((box[0] + box[2]) // 2, (box[1] + box[3]) // 2), label, font=f,
               anchor="mm", fill=255 if on else 0)
        if action:
            self.zone(box, **action)

    def finish(self):
        self.zone((SB + 1, 0, LW, HEAD), a="controls")  # added last: more specific zones win
        return self


def icon(d, key, cx, cy, col):
    if key == "books":
        for side in (-1, 1):
            d.line([(cx, cy-8), (cx+side*6, cy-11), (cx+side*15, cy-11),
                    (cx+side*15, cy+9), (cx+side*6, cy+9), (cx, cy+12), (cx, cy-8)],
                   fill=col, width=3, joint="curve")
    elif key == "lyrics":
        d.line((cx-6,cy+7,cx-6,cy-9,cx+10,cy-12,cx+10,cy+4),fill=col,width=3)
        d.line((cx-6,cy-6,cx+10,cy-9),fill=col,width=2)
        for dx,dy in ((-9,8),(7,5)):
            d.ellipse((cx+dx-5,cy+dy-4,cx+dx+4,cy+dy+4),fill=col)
    elif key == "todo":
        for dy in (-9, 0, 9):
            d.line((cx-14, cy+dy, cx-11, cy+dy+3, cx-6, cy+dy-3), fill=col, width=2)
            d.line((cx-2, cy+dy, cx+14, cy+dy), fill=col, width=3)
    elif key == "today":
        d.rounded_rectangle((cx - 11, cy - 11, cx + 11, cy + 11), radius=4, outline=col, width=3)
        d.line((cx - 6, cy, cx - 1, cy + 6, cx + 7, cy - 6), fill=col, width=3)
    elif key == "days":
        hourglass(d, cx, cy, 12, col)
    elif key == "calendar":
        d.rounded_rectangle((cx - 12, cy - 10, cx + 12, cy + 12), radius=3, outline=col, width=2)
        d.rectangle((cx - 12, cy - 10, cx + 12, cy - 4), fill=col)
        for i in range(3):
            for j in range(2):
                d.rectangle((cx - 8 + i * 6, cy + j * 6, cx - 5 + i * 6, cy + 3 + j * 6), fill=col)
    elif key == "habits":
        flame(d, cx, cy, 13, col)
    elif key == "weather":
        sun(d, cx, cy, 13, col)
    elif key == "news":
        d.rectangle((cx - 12, cy - 11, cx + 12, cy + 11), outline=col, width=2)
        for k in (-5, 0, 5):
            d.line((cx - 7, cy + k, cx + 7, cy + k), fill=col, width=2)
    elif key == "quote":
        f = F(34, "Bold")
        d.text((cx - d.textlength("“", font=f) / 2, cy - 18), "“", font=f, fill=col)
    elif key == "note":
        d.polygon([(cx - 11, cy - 12), (cx + 5, cy - 12), (cx + 11, cy - 6), (cx + 11, cy + 12), (cx - 11, cy + 12)], outline=col, width=2)
        d.line((cx - 6, cy - 2, cx + 6, cy - 2), fill=col, width=2)
        d.line((cx - 6, cy + 4, cx + 6, cy + 4), fill=col, width=2)
    elif key == "stats":
        for k, hgt in enumerate((10, 18, 14)):
            d.rectangle((cx - 12 + k * 9, cy + 12 - hgt, cx - 5 + k * 9, cy + 12), fill=col)
    elif key == "photo":
        d.rectangle((cx - 12, cy - 9, cx + 12, cy + 11), outline=col, width=2)
        d.polygon([(cx - 9, cy + 8), (cx - 2, cy - 1), (cx + 3, cy + 4), (cx + 6, cy + 1), (cx + 10, cy + 8)], fill=col)


# ---------------------------------------------------------------- screens
def draw_todo():
    return todo.draw(Canvas("todo", "To-do"), S, today(), F, wrap)


def draw_today():
    c = Canvas("today", now().strftime("%A"))
    d = c.d
    d.text((c.title_end + 14, 20), now().strftime("%d %B"), font=F(17), fill=MID)
    c.chip((int(c.header_right) - 68, 7, int(c.header_right) - 16, 49), "+", size=26, a="input", prompt="New task", act="add")
    # left column: weather now + today's events
    lx, rx = CX, CX + 300
    y = HEAD + 14
    w = S.get("weather", {}).get("now") or {}
    if w:
        weather_icon(d, w.get("weather_code"), lx + 26, y + 30, 24)
        d.text((lx + 64, y + 2), f"{round(w.get('temperature_2m', 0))}°", font=F(44, "Bold"), fill=0)
        d.text((lx + 150, y + 10), WEATHER_WORDS.get(w.get("weather_code"), ""), font=F(16, "SemiBold"), fill=0)
        d.text((lx + 150, y + 32), f"feels {round(w.get('apparent_temperature', 0))}°", font=F(14), fill=MID)
        y += 80
    d.text((lx, y), "Schedule", font=F(20, "SemiBold"), fill=0)
    y += 36
    ev = [e for e in S.get("events", []) if e["d"] == today().isoformat()]
    if not CFG.get("calendars"):
        d.text((lx, y), "Connect a calendar", font=F(18), fill=70)
        d.text((lx, y + 25), "in Kindle Studio.", font=F(18), fill=70)
    elif not ev:
        d.text((lx, y), "Nothing scheduled.", font=F(18, "Medium"), fill=0)
    for e in ev:
        lines = wrap(d, e["s"], F(17, "Medium"), rx-lx-96, 2)
        if y + 23 * len(lines) > LH - 20:
            break
        d.text((lx, y + 1), e["t"], font=F(15, "SemiBold"), fill=0)
        for k, ln in enumerate(lines):
            d.text((lx + 70, y + k * 23), ln, font=F(17, "Medium"), fill=0)
        y += 23 * len(lines) + 16
    d.line((rx - 16, HEAD + 12, rx - 16, LH - 14), fill=GREY, width=1)
    # right column: tasks you tick on the Kindle
    y = HEAD + 14
    d.text((rx, y), "Tasks", font=F(20, "SemiBold"), fill=0)
    y += 36
    tdy = today().isoformat()
    lists = todo.groups(S, tdy)
    tasks = lists["Open"] + [t for t in lists["Done"] if t["done"] == tdy]
    if not tasks:
        d.text((rx, y), "Tap + to add your first task.", font=F(19), fill=0)
    for i, t in enumerate(tasks):
        face = F(19, "SemiBold" if t.get("star") else "Regular")
        lines = wrap(d, t["name"], face, CR - rx - 38, 2)
        h = 26 * len(lines) + 23
        if y + h > LH - (51 if i+1 < len(tasks) else 10):
            d.text((rx + 38, y+6), f"View {len(tasks) - i} more in To-do", font=F(17, "SemiBold"), fill=0)
            c.zone((rx, y, CR, LH), a="show", screen="todo")
            break
        done = bool(t.get("done"))
        mid = y + h // 2
        d.rounded_rectangle((rx, mid-11, rx+22, mid+11), radius=4, outline=0, width=2, fill=0 if done else 255)
        if done:
            d.line((rx+4, mid, rx+9, mid+5, rx+18, mid-5), fill=255, width=2)
        for k, ln in enumerate(lines):
            baseline = mid + k*26 - 13*(len(lines)-1)
            d.text((rx+38, baseline), ln, font=face, fill=75 if done else 0, anchor="lm")
            if done:
                d.line((rx+38, baseline+1, rx+38+d.textlength(ln, font=face), baseline+1), fill=75)
        c.zone((rx-6, y, CR, y+h-1), a="task", id=t["id"])
        y += h
    return c.finish()


def draw_calendar():
    c = Canvas("calendar", "Calendar")
    d = c.d
    tdy = today()
    start = tdy - timedelta(days=tdy.weekday())
    days = [start + timedelta(days=i) for i in range(7)]
    ev = [e for e in S.get("events", []) if days[0].isoformat() <= e["d"] <= days[-1].isoformat()]
    d.text((c.title_end + 16, 20), f"{days[0].strftime('%d %b')} – {days[-1].strftime('%d %b')}", font=F(17), fill=MID)
    gx = CX + 34
    gw = (CR - gx) / 7
    top = HEAD + 6
    for i, day in enumerate(days):
        x0 = gx + i * gw
        dn = day.strftime("%a").upper()
        d.text((x0 + (gw - d.textlength(dn, font=F(12, "SemiBold"))) / 2, top), dn, font=F(12, "SemiBold"), fill=0 if day == tdy else MID)
        num = str(day.day)
        tw = d.textlength(num, font=F(22, "Medium"))
        if day == tdy:
            d.ellipse((x0 + gw / 2 - 18, top + 15, x0 + gw / 2 + 18, top + 51), fill=0)
        d.text((x0 + (gw - tw) / 2, top + 18), num, font=F(22, "Medium"), fill=255 if day == tdy else 0)
    y = top + 58
    rows = 0
    for i, day in enumerate(days):
        items = [e for e in ev if e["m"] is None and e["d"] == day.isoformat()]
        for k, e in enumerate(items[:3]):
            x0, yy = gx + i * gw + 2, y + k * 20
            if k == 2 and len(items) > 3:
                d.text((x0 + 4, yy + 2), f"+{len(items) - 2} more", font=F(12, "Bold"), fill=0)
                break
            d.rounded_rectangle((x0, yy, x0 + gw - 4, yy + 18), radius=4, fill=0)
            d.text((x0 + 4, yy + 2), fit(d, e["s"], F(12, "SemiBold"), gw - 12), font=F(12, "SemiBold"), fill=255)
        rows = max(rows, min(3, len(items)))
    y += rows * 20 + (4 if rows else 0)
    d.line((gx, y, CR, y), fill=0, width=1)
    h0, h1 = CFG.get("week_hours", [8, 23])
    gt, gb = y, LH - 8
    ph = (gb - gt) / (h1 - h0)
    for h in range(h0, h1 + 1):
        yy = gt + (h - h0) * ph
        d.line((gx, yy, CR, yy), fill=215, width=1)
        if h < h1 and (h - h0) % 2 == 0:
            d.text((CX - 2, yy - 6), f"{h % 12 or 12}{'am' if h < 12 else 'pm'}", font=F(11, "Medium"), fill=MID)
    for i in range(8):
        d.line((gx + i * gw, top + 56, gx + i * gw, gb), fill=200, width=1)
    for i, day in enumerate(days):
        items = sorted([e for e in ev if e["m"] is not None and e["d"] == day.isoformat()], key=lambda e: e["m"])
        lanes = []
        for e in items:
            for li, end in enumerate(lanes):
                if e["m"] >= end:
                    lanes[li], e["lane"] = e["m"] + e["len"], li
                    break
            else:
                lanes.append(e["m"] + e["len"])
                e["lane"] = len(lanes) - 1
        n = max(len(lanes), 1)
        for e in items:
            sm, em = max(e["m"], h0 * 60), min(e["m"] + e["len"], h1 * 60)
            if em <= h0 * 60 or sm >= h1 * 60:
                continue
            lw = (gw - 4) / n
            x0 = gx + i * gw + 2 + e["lane"] * lw
            y0 = gt + (sm / 60 - h0) * ph + 1
            y1 = max(y0 + 18, gt + (em / 60 - h0) * ph - 1)
            d.rounded_rectangle((x0, y0, x0 + lw - 2, y1), radius=4, fill=255, outline=0, width=2)
            room = max(1, int((y1 - y0 - 3) // 13))
            for k, ln in enumerate(wrap(d, e["s"], F(11, "SemiBold"), lw - 8, room)):
                d.text((x0 + 4, y0 + 2 + k * 13), ln, font=F(11, "SemiBold"), fill=0)
    t = now()
    if h0 * 60 <= t.hour * 60 + t.minute < h1 * 60:
        i = days.index(tdy)
        yy = gt + (t.hour + t.minute / 60 - h0) * ph
        d.line((gx + i * gw, yy, gx + (i + 1) * gw, yy), fill=0, width=3)
        d.ellipse((gx + i * gw - 5, yy - 5, gx + i * gw + 5, yy + 5), fill=0)
    if not CFG.get("calendars"):
        msg = "Add a calendar link on the studio website"
        d.rounded_rectangle((CX + 120, 280, CR - 60, 330), radius=8, fill=255, outline=0, width=2)
        d.text(((CX + CR + 60 - d.textlength(msg, font=F(17, "SemiBold"))) / 2, 293), msg, font=F(17, "SemiBold"), fill=0)
    return c.finish()


def draw_books(device_books="-", reading_tools=False):
    return library.draw(Canvas("books", "Books"), S, device_books, F, fit, reading_tools)


def draw_reader(device_books="-"):
    return reader_screen.draw(Canvas("reader", "Aviato Reader"), F, fit, reader_screen.fetch(),
                              library.current_title(device_books), today().isoformat())


def draw_scout():
    return scout_screen.draw(Canvas("scout", "Opportunities"), S, F, fit, wrap, CX, CR)


def draw_habits():
    return habits.draw(Canvas("habits", "Habits"), S, CFG.get("habits", []), today(), F, fit)


def draw_days():
    cd = CFG.get("countdown", {})
    c = Canvas("days", cd.get("title") or "Days left")
    d = c.d
    try:
        start, end = date.fromisoformat(cd["start"]), date.fromisoformat(cd["end"])
    except (KeyError, ValueError):
        d.text((CX, 120), "Set the start and end dates on the studio website.", font=F(22, "Medium"), fill=0)
        return c.finish()
    tdy = today()
    total = max(1, (end - start).days + 1)
    passed = max(0, min(total, (tdy - start).days))
    left = max(0, (end - tdy).days)
    y = HEAD + 24
    for k, (num, lab) in enumerate(((passed, "Days passed"), (left, "Days left"))):
        x = CX + k * 230
        d.rectangle((x, y + 12, x + 5, y + 128), fill=GREY)
        d.text((x + 16, y - 6), str(num), font=F(112, "Light"), fill=0)
        d.text((x + 18, y + 118), lab, font=F(16, "SemiBold"), fill=0)
    fol, target = (S.get("ig") or {}).get("followers"), int(cd.get("target") or 0) if str(cd.get("target") or "").isdigit() else 0
    if fol and target:  # countdown to a follower goal
        togo = max(0, target - fol)
        hist = sorted(S.get("ig_hist", {}).items())
        pace = None
        if len(hist) >= 2:
            (d0, v0), (d1, v1) = hist[max(0, len(hist) - 8)], hist[-1]
            pace = (v1 - v0) / max(1, (date.fromisoformat(d1) - date.fromisoformat(d0)).days)
        bx = CX + 470
        d.text((bx, y), f"{fol:,}", font=F(34, "Bold"), fill=0)
        d.text((bx, y + 42), "followers now", font=F(14), fill=MID)
        d.text((bx, y + 66), f"{togo:,} to go", font=F(20, "SemiBold"), fill=0)
        d.text((bx, y + 94), f"needs {togo / max(1, left):,.0f} a day", font=F(17), fill=0)
        d.text((bx, y + 118), f"pace {pace:+,.0f} a day" if pace is not None else "pace: needs 2 days of data", font=F(15), fill=MID)
    else:
        pct = round(100 * passed / total)
        d.text((CX + 480, y + 10), f"{pct}%", font=F(56, "Bold"), fill=0)
        d.text((CX + 482, y + 80), "of the way there", font=F(16), fill=MID)
    by, bh = y + 175, 96
    gap = 3 if total <= 60 else (1 if total <= 200 else 0)
    bw = (CR - CX - gap * (total - 1)) / total
    for i in range(total):
        x0 = CX + i * (bw + gap)
        box = (x0, by, x0 + max(1, bw), by + bh)
        if i < passed:
            d.rectangle(box, fill=0)
        elif i == passed:
            d.rectangle(box, fill=255, outline=0, width=2 if bw > 4 else 1)
        else:
            d.rectangle(box, fill=205)
    d.text((CX, by + bh + 10), start.strftime("%d %b"), font=F(14), fill=MID)
    lab = end.strftime("%d %b %Y")
    d.text((CR - d.textlength(lab, font=F(14)), by + bh + 10), lab, font=F(14), fill=MID)
    fy = LH - 52
    d.rounded_rectangle((CX, fy, CR, fy + 38), radius=8, fill=232)
    hourglass(d, CX + 20, fy + 19, 11, 0)
    d.text((CX + 40, fy + 8), "Days left until…", font=F(16, "Bold"), fill=0)
    note = cd.get("note") or end.strftime("%d %b %Y")
    d.text((CR - 14 - d.textlength(fit(d, note, F(15), 420), font=F(15)), fy + 9), fit(d, note, F(15), 420), font=F(15), fill=0)
    return c.finish()


def air_reading(instant):
    air = S.get("air") or {}
    if (air.get("source") != "CPCB" or air.get("city") != air_city()
            or air.get("location") != weather_location()
            or not -900 <= instant.timestamp() - air.get("time", 0) <= 3 * 3600):
        return "—", "Unavailable"
    return str(air["value"]), air["category"]


def solar_time(daily, key, day):
    """Open-Meteo supplies local wall times for each forecast date."""
    try:
        index = daily["time"].index(day)
        when = datetime.fromisoformat(daily[key][index])
        return when.strftime("%I:%M %p").lstrip("0")
    except (KeyError, IndexError, TypeError, ValueError):
        return "—"


def horizon(d, x, y, rising):
    d.arc((x-16, y-11, x+16, y+21), 180, 360, fill=0, width=3)
    d.line((x-24, y+6, x+24, y+6), fill=0, width=3)
    d.line((x-14, y+13, x+14, y+13), fill=0, width=2)
    for side in (-1, 1):
        d.line((x+side*16, y-9, x+side*21, y-14), fill=0, width=2)
        d.line((x+side*20, y, x+side*26, y-2), fill=0, width=2)
    tip, base = (y-33, y-17) if rising else (y-17, y-33)
    d.line((x, tip, x, base), fill=0, width=3)
    wing = tip + (7 if rising else -7)
    d.line([(x-7, wing), (x, tip), (x+7, wing)], fill=0, width=3)


def draw_weather():
    w = S.get("weather") or {}
    c = Canvas("weather", "Weather")
    d = c.d
    city = fit(d, CFG.get("city", ""), F(18, "Medium"), c.header_right - c.title_end - 32)
    d.text((c.title_end + 16, 30), city, font=F(18, "Medium"), fill=55, anchor="lm")
    if not w.get("now") or w.get("location", weather_location()) != weather_location():
        message = "Set your city on the studio website." if not city else "Waiting for the weather forecast."
        d.text((CX, 120), message, font=F(22, "Medium"), fill=0)
        return c.finish()

    instant = now()
    if w.get("offset") is not None:
        instant = instant.astimezone(timezone(timedelta(seconds=w["offset"])))
    day = instant.date().isoformat()
    n, dy = w["now"], w.get("daily") or {}
    if n.get("is_day") == 0 and n.get("weather_code") in (0, 1):
        d.arc((CX+16, 96, CX+114, 194), 32, 251, fill=0, width=4)
        d.arc((CX+41, 76, CX+139, 174), 70, 213, fill=0, width=4)
    else:
        weather_icon(d, n.get("weather_code"), CX + 66, 145, 54)
    def number(v):
        return str(round(v)) if isinstance(v, (float, int)) else "—"
    degrees = number(n.get("temperature_2m")) + "°"
    face = F(104, "Light") if d.textlength(degrees, font=F(104, "Light")) < 215 else F(84, "Light")
    d.text((CX + 250, 142), degrees, font=face, anchor="mm", fill=0)
    d.text((CX + 374, 92), WEATHER_WORDS.get(n.get("weather_code"), ""), font=F(29, "Bold"), fill=0)
    d.text((CX + 374, 134), f"Feels like {number(n.get('apparent_temperature'))}°", font=F(20), fill=0)
    detail = f"Humidity {number(n.get('relative_humidity_2m'))}% · Wind {number(n.get('wind_speed_10m'))} km/h"
    d.text((CX + 374, 167), detail, font=F(17, "Medium"), fill=45)

    for y in (231, 355):
        d.line((CX, y, CR, y), fill=0, width=2)
    for x in (340, 563):
        d.line((x, 252, x, 335), fill=115, width=1)
    value, category = air_reading(instant)
    d.text((CX+8, 246), "AQI", font=F(18, "SemiBold"), fill=30)
    d.text((CX+8, 271), value, font=F(40, "SemiBold"), fill=0)
    d.text((CX+8, 322), category, font=F(16, "Medium"), fill=0)
    for x, key in ((340, "sunrise"), (563, "sunset")):
        horizon(d, x+47, 304, key == "sunrise")
        d.text((x+87, 258), key.capitalize(), font=F(19, "Medium"), fill=35)
        d.text((x+87, 289), solar_time(dy, key, day), font=F(28, "SemiBold"), fill=0)

    days = [(i, t) for i, t in enumerate(dy.get("time", [])) if t >= day][:5]
    cw = (CR - CX) / max(1, len(days))
    def daily(key, index):
        values = dy.get(key) or []
        return values[index] if index < len(values) else None

    for column, (i, t) in enumerate(days):
        x = CX + (column + 0.5) * cw
        lab = "Today" if t == day else date.fromisoformat(t).strftime("%a")
        d.text((x, 388), lab, font=F(19, "Bold"), fill=0, anchor="mm")
        if daily("weather_code", i) is not None:
            weather_icon(d, daily("weather_code", i), x, 444, 29)
        temps = f"{number(daily('temperature_2m_max', i))}° / {number(daily('temperature_2m_min', i))}°"
        d.text((x, 505), temps, font=F(21, "SemiBold"), fill=0, anchor="mm")
        rain = daily("precipitation_probability_max", i)
        if rain is not None:
            d.text((x, 536), f"Rain {rain}%", font=F(16, "Medium"), fill=45, anchor="mm")
    d.line((CX, 563, CR, 563), fill=140)
    d.text((CX, 581), "Open-Meteo · CPCB", font=F(15, "Medium"), fill=65, anchor="lm")
    if value != "—":
        stamp = datetime.fromtimestamp(S["air"]["time"], instant.tzinfo).strftime("%H:%M")
        d.text((CR, 581), f"AQI at {stamp} local time", font=F(15, "Medium"), fill=65, anchor="rm")
    return c.finish()


def draw_news():
    c = Canvas("news", "Hacker News")
    d = c.d
    items = S.get("news", [])
    if not items:
        d.text((CX, 120), "Loading stories…", font=F(22, "Medium"), fill=0)
    y = HEAD + 12
    for i, it in enumerate(items):
        lines = wrap(d, it["t"], F(17, "SemiBold"), CR - CX - 40, 2)
        h = 21 * len(lines) + 24
        if y + h > LH - 8:
            break
        d.text((CX, y), f"{i + 1}", font=F(17, "Bold"), fill=MID)
        for k, ln in enumerate(lines):
            d.text((CX + 34, y + k * 21), ln, font=F(17, "SemiBold"), fill=0)
        d.text((CX + 34, y + 21 * len(lines) + 1), f"{it['p']} points · {it['c']} comments · {it['u']}", font=F(12), fill=MID)
        y += h + 4
    return c.finish()


def draw_quote():
    c = Canvas("quote", "Quote of the day")
    d = c.d
    q = S.get("quote") or {}
    if not q.get("q"):
        q = quotes.for_day(today())  # nothing saved yet: show today's pick
    text = q["q"]
    size = 45 if len(text) < 90 else (36 if len(text) < 160 else 29)
    lines = wrap(d, text, F(size, "Medium"), CR - CX - 60, 7)
    lh = int(size * 1.3)
    y = (HEAD + LH) / 2 - len(lines) * lh / 2 - 20
    d.text((CX, y - size * 1.4), "“", font=F(size * 2, "Bold"), fill=GREY)
    for k, ln in enumerate(lines):
        d.text((CX + 30, y + k * lh), ln, font=F(size, "Medium"), fill=0)
    # "— Author, Book" on one line (fit() trims with … if ever too wide)
    d.text((CX + 30, y + len(lines) * lh + 18), fit(d, quotes.byline(q), F(20, "SemiBold"), CR - CX - 30),
           font=F(20, "SemiBold"), fill=MID)
    mid = (CX + CR) // 2
    d.line((CX, LH - 66, CR, LH - 66), fill=GREY)
    for x, label in ((CX, "From X"), (mid, "Next quote")):
        d.text((x + 16, LH - 47), label, font=F(22, "SemiBold"), fill=0)
    c.zone((CX, LH - 66, mid, LH), a="quote_x")
    c.zone((mid, LH - 66, CR, LH), a="quote_next")
    c.zone((CX, HEAD, CR, LH - 66), a="quote_next")
    return c.finish()


def draw_note():
    n = CFG.get("note", {})
    c = Canvas("note", n.get("title") or "Note")
    d = c.d
    y = HEAD + 16
    for para in str(n.get("text", "")).split("\n"):
        for ln in wrap(d, para, F(22), CR - CX) if para.strip() else [""]:
            if y > LH - 40:
                break
            d.text((CX, y), ln, font=F(22), fill=0)
            y += 30
    return c.finish()


def photo_files():
    return sorted(f for f in os.listdir(PHOTO_DIR) if f.endswith(".png"))


def draw_photo():
    files = photo_files()
    if not files:
        c = Canvas("photo", "Photo")
        c.d.text((CX, 120), "Upload photos on the studio website.", font=F(22, "Medium"), fill=0)
        return c.finish()
    im = Image.open(os.path.join(PHOTO_DIR, files[S.get("photo_i", 0) % len(files)])).convert("L")
    c = Canvas("photo", "")
    c.im.paste(im, (SB + 3, 0))
    c.zones = [z for z in c.zones if z.get("a") in ("show", "back")]
    c.zone((SB + 3, 0, LW, LH), a="photo_next")
    return c


def save_photo(raw, name):
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    im = ImageOps.fit(im, (LW - SB - 3, LH), Image.LANCZOS, centering=(0.5, 0.4)).convert("L")
    im = ImageEnhance.Sharpness(ImageOps.autocontrast(im, cutoff=1)).enhance(1.4)
    safe = re.sub(r"[^\w.-]", "_", os.path.splitext(name)[0])[:40] or "photo"
    fn = f"{int(time.time())}-{safe}.png"
    im.save(os.path.join(PHOTO_DIR, fn))
    return fn


def draw_controls():
    c = Canvas(None, "Controls")
    d = c.d
    back = S.get("return_to") or (CFG["screens"] or ["today"])[0]
    c.chip((CX, HEAD + 12, CR, HEAD + 62), "Refresh now", on=True, size=22, a="show", screen=back)

    def row(y, title, opts, current, **base):
        d.text((CX, y), title, font=F(14, "Bold"), fill=0)
        bw = (CR - CX - 8 * (len(opts) - 1)) / len(opts)
        for i, (val, lab) in enumerate(opts):
            x0 = int(CX + i * (bw + 8))
            c.chip((x0, y + 22, int(x0 + bw), y + 62), lab, on=(val == current), size=16, **{**base, "v": val})

    y = HEAD + 78
    row(y, "MODE", [(0, "Live"), (1, "Static, Wi-Fi off")], 1 if S.get("static") else 0, a="set_static")
    row(y + 74, "AUTO REFRESH EVERY", [(0, "3× a day"), (900, "15m"), (1800, "30m"), (3600, "1h")],
        S.get("refresh_s", CFG.get("refresh_seconds", 1800)), a="set_refresh")
    row(y + 148, "SCREENS", [(1, "Rotate"), (0, "Stay put")], 1 if S.get("rotate", False) else 0, a="set_rotate")
    row(y + 222, "WI-FI BETWEEN REFRESHES", [(0, "Keep on"), (1, "Turn off")], 1 if S.get("wifi_off", False) else 0, a="set_wifi")
    row(y + 296, "BRIGHTNESS %", [(v, "Off" if v == 0 else str(v)) for v in (0, 10, 25, 50, 75, 100)], S.get("light"), a="set_light")
    return c.finish()


def draw_stats():
    c = Canvas("stats", "Stats")
    d = c.d
    ig, yt = S.get("ig") or {}, S.get("yt") or {}
    if not ig and not yt:
        d.text((CX, 110), "Add an Instagram token or a YouTube handle to config.json.", font=F(20, "Medium"), fill=0)
        d.text((CX, 145), "Ask Claude: \"set up the Stats screen\".", font=F(17), fill=MID)
        return c.finish()

    def change(hist, cur):
        """'+N today   +N this week' when those days were recorded, else '+N since <first day>'."""
        def at(days):  # value recorded on the day `days` ago, or a day either side
            for k in (days, days + 1, days - 1):
                v = hist.get((today() - timedelta(days=k)).isoformat())
                if v is not None and k > 0:
                    return v
            return None
        sign = lambda n: f"+{n:,}" if n >= 0 else f"{n:,}"
        d1, d7 = at(1), at(7)
        parts = ([f"{sign(cur - d1)} today"] if d1 is not None else []) + ([f"{sign(cur - d7)} this week"] if d7 is not None else [])
        if parts:
            return "    ".join(parts)
        older = sorted(k for k in hist if k < today().isoformat())
        return f"{sign(cur - hist[older[0]])} since {date.fromisoformat(older[0]).strftime('%d %b')}" if older else "tracking starts today"

    y = HEAD + 20
    for label, val, hist in (("INSTAGRAM" + (f" · @{ig['username']}" if ig.get("username") else ""), ig.get("followers"), S.get("ig_hist", {})),
                             ("YOUTUBE" + (f" · @{CFG.get('youtube_handle', '').lstrip('@')}" if yt else ""), yt.get("subs"), S.get("yt_hist", {}))):
        if val is None:
            continue
        d.text((CX, y), label, font=F(16, "Bold"), fill=MID)
        d.text((CX, y + 20), f"{val:,}", font=F(84, "Bold"), fill=0)
        d.text((CX + 4, y + 124), change(hist, val), font=F(20, "Medium"), fill=0)
        y += 190
    return c.finish()


def draw_lyrics():
    # Search and the timed view run on the Kindle itself (trmnllyrics.lua).
    # This picture only shows up when the tab comes round in the normal rotation.
    c = Canvas("lyrics", "Lyrics")
    c.d.text((446, 290), "Tap Lyrics to find a song", font=F(30, "SemiBold"), fill=0, anchor="mm")
    c.d.text((446, 340), "The words follow a timer that you start with the music.", font=F(19), fill=55, anchor="mm")
    return c.finish()


DRAW = {"reader": draw_reader, "scout": draw_scout, "books": draw_books, "todo": draw_todo, "lyrics": draw_lyrics, "today": draw_today, "calendar": draw_calendar, "habits": draw_habits, "days": draw_days, "weather": draw_weather,
        "news": draw_news, "quote": draw_quote, "stats": draw_stats, "note": draw_note, "photo": draw_photo, "controls": draw_controls}


def rotate_for_kindle(im, zones, angle):
    out = im.rotate(angle, expand=True)
    new = []
    for z in zones:
        x0, y0, x1, y1 = z["x"], z["y"], z["x"] + z["w"], z["y"] + z["h"]
        if angle == 90:
            nx0, ny0, nx1, ny1 = y0, 1 - x1, y1, 1 - x0
        else:
            nx0, ny0, nx1, ny1 = 1 - y1, x0, 1 - y0, x1
        new.append({**z, "x": nx0, "y": ny0, "w": nx1 - nx0, "h": ny1 - ny0})
    return out, new


def render(screen, for_kindle=True, cfg_override=None, device_books="-", reading_tools=False, landscape=False):
    with LOCK:
        saved = dict(CFG)
        if cfg_override:
            CFG.update(cfg_override)
        try:
            CFG["_reader_enabled"], CFG["_back"] = reading_tools, landscape
            if screen == "books":
                c = draw_books(device_books, reading_tools)
            elif screen == "reader":
                c = draw_reader(device_books)
            else:
                c = DRAW[screen]()
        finally:
            CFG.clear()
            CFG.update(saved)
    if not for_kindle:
        buf = io.BytesIO()
        c.im.save(buf, "PNG")
        return buf.getvalue()
    im, zones = (c.im, c.zones) if landscape else rotate_for_kindle(c.im, c.zones, CFG.get("rotation", 90))
    name = f"{screen}-{hashlib.md5(im.tobytes()).hexdigest()[:10]}"
    path = os.path.join(IMG_DIR, name + ".png")
    if not os.path.exists(path):
        im.save(path, optimize=True)
        for old in sorted((os.path.join(IMG_DIR, f) for f in os.listdir(IMG_DIR)), key=os.path.getmtime)[:-16]:
            os.remove(old)
    return name, zones


def render_for_reader(screen, rotated=False):
    # Same drawing as render(), but nothing is written to IMG_DIR, so the
    # dashboard Kindle's image cache and screen rotation are untouched.
    with LOCK:
        c = DRAW[screen]()
    im, zones = rotate_for_kindle(c.im, c.zones, CFG.get("rotation", 90)) if rotated else (c.im, c.zones)
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue(), zones


# ---------------------------------------------------------------- taps from the Kindle
def do_action(q):
    a = q.get("a")
    with LOCK:
        cur = S.get("last_screen") or (CFG["screens"] or ["today"])[0]
        if cur == "controls":
            cur = S.get("return_to") or (CFG["screens"] or ["today"])[0]
        if a == "show" and q.get("screen") in DRAW:
            S["pin"] = q["screen"]
            if q["screen"] == "habits":
                habits.select(S, today())
            if q["screen"] == "todo":
                todo.select(S)
            if q["screen"] == "books":
                library.select(S)
        elif a and a.startswith("books_"):
            if not library.tap(S, q):
                return False
        elif a and a.startswith("todo_"):
            if not todo.tap(S, q, today().isoformat()):
                return False
        elif a and a.startswith("scout_"):
            if not scout_screen.tap(S, q):
                return False
        elif a == "controls":
            S["return_to"], S["pin"] = cur, "controls"
        elif a == "task":
            for t in S["tasks"]:
                if t["id"] == q.get("id"):
                    t["done"] = None if t.get("done") else today().isoformat()
            S["pin"] = cur
        elif a == "add" and q.get("text", "").strip():
            todo.update(S, {"add": q["text"]}, today().isoformat())
            S["pin"] = cur
        elif a and a.startswith("habits_"):
            if not habits.tap(S, CFG.get("habits", []), q, today()):
                return False
        elif a == "quote_x":
            index = S.get("quote_x_index", 0)
            pick = quotes.from_x(index, today())
            pick["i"] = (S.get("quote") or {}).get("i", today().toordinal())
            S["quote"] = pick
            S["quote_x_index"] = (index + 1) % len(quotes.X_QUOTES)
            S["pin"] = "quote"
        elif a == "quote_next":
            # Next in the shuffled order; old saved quotes without "i" start from today's slot
            cur_q = S.get("quote") or {}
            S["quote"] = quotes.entry(cur_q.get("i", today().toordinal()) + 1, today())
            S["pin"] = "quote"
        elif a == "photo_next":
            S["photo_i"] = S.get("photo_i", 0) + 1
            S["pin"] = "photo"
        elif a == "set_refresh" and str(q.get("v", "")).isdigit():
            S["refresh_s"] = 0 if q["v"] == "0" else max(60, min(3600, int(q["v"])))
            S["pin"] = "controls"
        elif a == "set_rotate":
            S["rotate"] = q.get("v") == "1"
            S["pin"] = "controls"
        elif a == "set_static":
            S["static"] = q.get("v") == "1"
            S["pin"] = cur if S["static"] else "controls"
        elif a == "set_wifi":
            S["wifi_off"] = q.get("v") == "1"
            S["pin"] = "controls"
        elif a == "set_light" and str(q.get("v", "")).isdigit():
            S["light"] = max(0, min(100, int(q["v"])))
            S["light_seq"] = S.get("light_seq", 0) + 1
            S["pin"] = "controls"
        else:
            return False
    save()
    return True


def next_screen():
    with LOCK:
        screens = [s for s in CFG["screens"] if s in DRAW] or ["today"]
        if S["pin"] in DRAW:
            screen = S["pin"]
            if screen in screens:
                S["idx"] = screens.index(screen)
            S["pin"] = None
        elif S.get("rotate", False) or S["idx"] < 0:
            S["idx"] = (S["idx"] + 1) % len(screens)
            screen = screens[S["idx"]]
        else:
            screen = S.get("last_screen") if S.get("last_screen") in screens else screens[S["idx"] % len(screens)]
        return screen


def quiet_now(t):
    qs, qe = CFG.get("quiet_hours", [23, 7])
    return t.hour >= qs or t.hour < qe


def refresh_seconds():
    t = now()
    refresh = S.get("refresh_s", CFG.get("refresh_seconds", 1800))
    qs, qe = CFG.get("quiet_hours", [23, 7])
    if t.hour >= qs or t.hour < qe:  # night: one wake-up in the morning
        wake = t.replace(hour=qe, minute=0, second=0, microsecond=0)
        refresh = int(((wake if wake > t else wake + timedelta(days=1)) - t).total_seconds())
    if refresh == 0:  # "3x a day"
        hours = sorted(CFG.get("refresh_times", [7, 13, 19]))
        nxt = [t.replace(hour=h, minute=0, second=0, microsecond=0) for h in hours]
        nxt = [x for x in nxt if x > t] or [t.replace(hour=hours[0], minute=0, second=0, microsecond=0) + timedelta(days=1)]
        refresh = max(60, int((nxt[0] - t).total_seconds()))
    if S.get("wifi_hold_until", "") > now().isoformat():
        refresh = min(refresh, 600)
    return refresh


# ---------------------------------------------------------------- studio settings
def clean_settings(b):
    out = {}
    if isinstance(b.get("screens"), list):
        out["screens"] = [s for s in b["screens"] if s in LABELS][:MAX_SCREENS] or ["today"]
    if b.get("rotation") in (90, 270):
        out["rotation"] = b["rotation"]
    if isinstance(b.get("habits"), list):
        out["habits"] = habits.settings(b["habits"], CFG.get("habits", []))
    if isinstance(b.get("calendars"), list):
        out["calendars"] = [{"name": str(c.get("name") or "Calendar")[:30], "url": str(c.get("url", "")).strip(),
                             "on": c.get("on", True) is not False}
                            for c in b["calendars"] if str(c.get("url", "")).startswith("http")][:12]
    if isinstance(b.get("countdown"), dict):
        cd = b["countdown"]
        out["countdown"] = {k: str(cd.get(k, ""))[:60] for k in ("title", "start", "end", "note", "target")}
    if isinstance(b.get("note"), dict):
        out["note"] = {"title": str(b["note"].get("title", "Note"))[:40], "text": str(b["note"].get("text", ""))[:2000]}
    if isinstance(b.get("week_hours"), list) and len(b["week_hours"]) == 2:
        h0, h1 = int(b["week_hours"][0]), int(b["week_hours"][1])
        if 0 <= h0 < h1 <= 24:
            out["week_hours"] = [h0, h1]
    if "city" in b and str(b["city"]).strip() != CFG.get("city"):
        city = str(b["city"]).strip()[:60]
        if city:
            try:
                lat, lon, label = geocode(city)
                out.update({"city": label, "lat": lat, "lon": lon})
            except Exception as exc:
                raise ValueError("City lookup unavailable. Please try again.") from exc
        else:
            out.update({"city": "", "lat": None, "lon": None})
    return out


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # Studio and tap URLs may contain credentials or private text.
        path = self.path.split("?")[0].split("/img/")[0] or "/img"
        print(now().strftime("%H:%M:%S"), self.command, "/opds" if path.startswith("/opds") else path, args[1] if len(args)>1 else "-", flush=True)

    def send(self, body, ctype="application/json", code=200):
        if not isinstance(body, (bytes, bytearray)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(body)

    def studio_ok(self, q):
        if self.client_address[0] == CFG.get("reader_ip"):
            return False
        if CFG.get("studio_ip") and self.connection.getsockname()[0] != CFG["studio_ip"]:
            return False
        return q.get("k") == CFG["studio_token"]

    def display(self, screen):
        # The newer plugin sends X-Dash: the picture it already shows, or "-".
        # It gets a landscape picture inside the reply instead of a second download.
        shown = self.headers.get("X-Dash")
        with LOCK:
            if self.headers.get("percent-charged"):
                S["battery"] = self.headers.get("percent-charged")
            S["last_seen"] = now().isoformat()
        name, zones = render(screen, device_books=self.headers.get("X-Books"), landscape=shown is not None,
                             reading_tools=self.headers.get("X-Aviato-Reader") == "1" and reader_bridge.paired(self, CFG))
        S["last_image"], S["last_screen"] = name, screen
        save()
        host = f"{self.connection.getsockname()[0]}:{CFG['port']}"
        # The Kindle's loopback relay forwards only to this server over Tailscale.
        if self.headers.get("Host") == "127.0.0.1:18787" and CFG.get("studio_ip") in (None, self.connection.getsockname()[0]):
            host = "127.0.0.1:18787"
        hold = S.get("wifi_hold_until", "") > now().isoformat()
        reply = {"status": 0, "image_url": f"http://{host}/img/{name}.png", "filename": name,
                 "refresh_rate": refresh_seconds(), "zones": zones,
                 "frontlight": S.get("light"), "frontlight_seq": S.get("light_seq", 0),
                 "static": bool(S.get("static")) and not hold,
                 "wifi_off": bool(S.get("wifi_off", False)) and not hold}
        # At night the Kindle may sleep until the next refresh. Not while a
        # picture is pinned or Wi-Fi is being held on.
        if quiet_now(now()) and not (reply["static"] or hold):
            reply["quiet"] = True
        if shown is not None:
            reply["rotation"] = CFG.get("rotation", 90)
            if shown != name:
                with open(os.path.join(IMG_DIR, name + ".png"), "rb") as f:
                    reply["image"] = base64.b64encode(f.read()).decode()
        return reply

    def do_HEAD(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/opds" or u.path.startswith("/opds/"):
            return library.serve(self, u.path, dict(urllib.parse.parse_qsl(u.query)))
        self.send_error(404)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query, keep_blank_values=True))
        if u.path == "/opds" or u.path.startswith("/opds/"):
            return library.serve(self, u.path, q)
        if u.path == "/api/display":
            if self.headers.get("access-token") != CFG["device_key"]:
                return self.send({"status": 500, "error": "Wrong API key. Run the setup again or copy the key from config.json."})
            return self.send(self.display(next_screen()))
        if u.path.startswith("/img/") and re.fullmatch(r"/img/[\w-]+\.png", u.path):
            if not self.studio_ok(q) and self.headers.get("access-token") != CFG["device_key"]:
                return self.send({"error": "unauthorized"}, code=403)
            p = os.path.join(IMG_DIR, os.path.basename(u.path))
            return self.send(open(p, "rb").read(), "image/png") if os.path.exists(p) else self.send({"error": "not found"}, code=404)
        if u.path == "/kindle/act":
            if self.headers.get("access-token") != CFG["device_key"]:
                return self.send({"error": "bad key"}, code=403)
            ok = do_action(q)
            if self.headers.get("X-Dash") is None:  # older plugin: it asks for the screen separately
                return self.send({"ok": ok})
            # A tap that no longer applies redraws the same screen rather than moving on
            screen = next_screen() if ok or S.get("last_screen") not in DRAW else S["last_screen"]
            return self.send({**self.display(screen), "ok": ok})
        if u.path in ("/reader/info", "/reader/screen", "/reader/act"):
            # Aviato Reader (server side, holds the device key) shows these screens in the Kindle browser.
            if self.headers.get("access-token") != CFG["device_key"]:
                return self.send({"error": "bad key"}, code=403)
            if u.path == "/reader/info":
                return self.send({"screens": [s for s in CFG["screens"] if s in DRAW], "labels": LABELS,
                                  "all": [s for s in LABELS if s in DRAW]})
            if u.path == "/reader/screen":
                if q.get("screen") not in DRAW:
                    return self.send({"error": "unknown screen"}, code=404)
                png, zones = render_for_reader(q["screen"], q.get("rot") == "1")
                return self.send({"png": base64.b64encode(png).decode(), "zones": zones})
            return self.send({"ok": do_action(q)})
        if u.path == "/health":
            return self.send({"ok": True})
        if not self.studio_ok(q):
            return self.send({"error": "Open the studio link the setup printed (it has ?k=...)"}, code=403)
        if u.path in ("/", "/studio"):
            return self.send(open(os.path.join(HERE, "studio.html"), "rb").read(), "text/html; charset=utf-8")
        if u.path == "/studio/state":
            return self.send({"cfg": {k: CFG.get(k) for k in ("screens", "rotation", "habits", "calendars", "countdown",
                                                             "note", "city", "week_hours")},
                              "labels": LABELS, "max_screens": MAX_SCREENS, "battery": S.get("battery"), "last_seen": S.get("last_seen"),
                              "last_screen": S.get("last_screen"), "last_image": S.get("last_image"),
                              "refresh_s": S.get("refresh_s", CFG.get("refresh_seconds", 1800)), "rotate": S.get("rotate", False),
                              "static": bool(S.get("static")), "wifi_off": bool(S.get("wifi_off", False)), "light": S.get("light"),
                              "tasks": S["tasks"], "task_lists": todo.groups(S, today().isoformat()),
                              "photos": photo_files()[::-1]})
        if u.path == "/studio/preview" and q.get("screen") in DRAW:
            override = None
            if q.get("draft"):
                try:
                    override = clean_settings(json.loads(q["draft"]))
                    override.pop("city", None)
                except Exception:
                    override = None
            return self.send(render(q["screen"], for_kindle=False, cfg_override=override), "image/png")
        if u.path == "/studio/catalog":
            path = os.path.join(HERE, "..", "catalog", "larapaper_recipes.json") if q.get("src") == "community" else CATALOG
            return self.send(open(path, "rb").read() if os.path.exists(path) else b"[]")
        if u.path.startswith("/studio/photo/"):
            p = os.path.join(PHOTO_DIR, os.path.basename(u.path))
            return self.send(open(p, "rb").read(), "image/png") if os.path.exists(p) else self.send({"error": "not found"}, code=404)
        self.send({"error": "not found"}, code=404)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/kindle/reader":
            return reader_bridge.handle(self, CFG, u.query)
        q = dict(urllib.parse.parse_qsl(u.query))
        if not self.studio_ok(q):
            return self.send({"error": "bad link"}, code=403)
        n = int(self.headers.get("Content-Length", 0) or 0)
        if not 0 <= n <= 40_000_000:
            return self.send({"error": "invalid size"}, code=413)
        raw = self.rfile.read(n) if n else b""
        if u.path == "/studio/photo":
            if not 0 < n < 40_000_000:
                return self.send({"error": "empty or too big"}, code=400)
            try:
                fn = save_photo(raw, q.get("name", "photo"))
            except Exception as e:
                return self.send({"error": f"could not read image ({e}). Save it as JPEG and try again."}, code=400)
            with LOCK:
                S["photo_i"] = photo_files().index(fn)
                S["pin"] = "photo"
            save()
            return self.send({"ok": True})
        body = json.loads(raw or b"{}")
        if u.path == "/studio/save":
            try:
                new = clean_settings(body)
            except ValueError as exc:
                return self.send({"error": str(exc)}, code=400)
            with LOCK:
                CFG.update(new)
                save_cfg()
            threading.Thread(target=refresh_all, daemon=True).start()
            return self.send({"ok": True, "saved": list(new)})
        if u.path == "/studio/act":
            ok = do_action(q)
            with LOCK:
                if q.get("a", "").startswith("set_") and S.get("pin") == "controls":
                    S["pin"] = None  # changed on the website: don't flip the Kindle to Controls
            save()
            return self.send({"ok": ok})
        if u.path == "/studio/tasks":
            with LOCK:
                if not todo.update(S, body, today().isoformat()):
                    return self.send({"error": "Check the task and date."}, code=400)
                save()
            return self.send({"ok": True})
        if u.path == "/studio/photo_delete":
            name = os.path.basename(body.get("name", ""))
            if name in photo_files():
                os.remove(os.path.join(PHOTO_DIR, name))
            return self.send({"ok": True})
        if u.path == "/studio/wifi_hold":
            with LOCK:
                S["wifi_hold_until"] = (now() + timedelta(minutes=max(0, min(120, int(q.get("min", 20)))))).isoformat()
            save()
            return self.send({"ok": True, "until": S["wifi_hold_until"]})
        self.send({"error": "not found"}, code=404)


# Who may connect by default: this computer, a home network, or your own
# Tailscale devices. Public internet addresses are always dropped.
PRIVATE = [ipaddress.ip_network(n) for n in
           ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")]


class PrivateServer(ThreadingHTTPServer):
    allowed = PRIVATE

    def verify_request(self, request, client_address):
        addr = ipaddress.ip_address(client_address[0])
        return any(addr in network for network in self.allowed) or (
            request.getsockname()[0] == CFG.get("studio_ip") and str(addr) == CFG.get("reader_ip"))


if __name__ == "__main__":
    if "--print-keys" in sys.argv:
        print(json.dumps({"device_key": CFG["device_key"], "studio_token": CFG["studio_token"], "port": CFG["port"]}))
        save_cfg()
        sys.exit(0)
    save_cfg()
    threading.Thread(target=refresher, daemon=True).start()
    # Optional in config.json, to be stricter: "listeners": {"<this computer's IP>": "192.168.1.0/24"}
    # opens only that address, and only to that network.
    listeners = CFG.get("listeners") or {"0.0.0.0": None}
    def serve(address, clients):
        while True:
            try:
                with PrivateServer((address, CFG["port"]), Handler) as srv:
                    srv.allowed = [ipaddress.ip_network(clients)] if clients else PRIVATE
                    srv.serve_forever()
            except OSError as exc:
                print("Listener unavailable:", exc.errno, flush=True)
                time.sleep(10)
    for address, clients in listeners.items():
        threading.Thread(target=serve, args=(address, clients), daemon=True).start()
    threading.Event().wait()
