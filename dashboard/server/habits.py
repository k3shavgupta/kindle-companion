"""E-ink habit check-ins. Saved keys are independent of editable labels."""
import calendar
from datetime import date, timedelta
from uuid import uuid4

LIMIT = 12
MARKS = {"done": "Done", "miss": "Missed", "skip": "Rest"}
VIEWS = {"day": "Today", "week": "7 days", "month": "Month"}
ONE_DAY = timedelta(days=1)


def settings(rows, existing):
    """Reuse the original name as a key for dashboards with name-based logs."""
    if len(rows) > LIMIT:
        raise ValueError("Up to 12 habits fit on the Kindle.")
    current = {h["name"]: h.get("id", h["name"]) for h in existing}
    result, names, keys = [], set(), set()
    for row in rows:
        name = " ".join(str(row.get("name", "")).split()) if isinstance(row, dict) else ""
        if not 1 <= len(name) <= 30:
            raise ValueError("Use 1 to 30 characters for each habit.")
        key = row.get("id")
        if key not in current.values():
            key = current.get(name) or uuid4().hex
        if name.casefold() in names or key in keys:
            raise ValueError("Give each habit a different name.")
        names.add(name.casefold())
        keys.add(key)
        result.append({"id": key, "name": name})
    return result


def value(log, key, day):
    return log.get(day.isoformat(), {}).get(key)


def streak(log, key, today):
    """Rest pauses a run. A miss or a blank completed day ends it."""
    day = today if value(log, key, today) else today - ONE_DAY
    count = 0
    while (mark := value(log, key, day)) in ("done", "skip"):
        count += mark == "done"
        day -= ONE_DAY
    return count


def select(state, today, view="day", end=None, mode="done"):
    state["habits_view"] = {"as_of": today.isoformat(), "view": view,
                            "end": (end or today).isoformat(), "mode": mode}


def current(state, today):
    page = state.get("habits_view", {})
    if page.get("as_of") != today.isoformat():
        return "day", today, "done"
    return page["view"], date.fromisoformat(page["end"]), page["mode"]


def tap(state, rows, q, today):
    """The displayed square specifies both values so retries don't toggle twice."""
    action = q["a"]
    if action == "habits_mode":
        if q.get("mode") not in MARKS:
            return False
        view, end, _ = current(state, today)
        select(state, today, view, end, q["mode"])
    else:
        try:
            day = date.fromisoformat(q.get("day", ""))
        except (ValueError, TypeError):
            return False
        if day > today or day.year < 1900:
            return False
        if action == "habits_view" and q.get("view") in VIEWS:
            select(state, today, q["view"], day)
        elif action == "habits_mark":
            key, mark = q.get("id"), q.get("mark")
            if key not in [r.get("id", r["name"]) for r in rows] or mark not in (*MARKS, "clear"):
                return False
            log = state["habit_log"]
            iso = day.isoformat()
            if q.get("before") == (value(log, key, day) or "clear"):
                if mark == "clear":
                    if iso in log:
                        log[iso].pop(key, None)
                        if not log[iso]:
                            del log[iso]
                else:
                    log.setdefault(iso, {})[key] = mark
        else:
            return False
    state["pin"] = "habits"
    return True


def symbol(d, x, y, mark, radius, ink=0):
    r = radius
    w = max(2, r // 3)
    if mark == "done":
        d.line((x-r, y, x-r//4, y+r*2//3, x+r, y-r*3//4), fill=ink, width=w, joint="curve")
    elif mark == "skip":
        d.line((x-r, y, x+r, y), fill=ink, width=w)
    elif mark == "miss":
        r = max(3, r*3//4)
        d.line((x-r, y-r, x+r, y+r), fill=ink, width=w)
        d.line((x-r, y+r, x+r, y-r), fill=ink, width=w)


def draw(c, state, rows, today, font, fit):
    d, log = c.d, state["habit_log"]
    view, end, mode = current(state, today)
    keys = [r.get("id", r["name"]) for r in rows]
    left, right = 108, 784

    def text(x, y, label, size=17, weight="Medium", anchor="lm", ink=0):
        d.text((x, y), label, font=font(size, weight), fill=ink, anchor=anchor)

    def name(x, y, row, width, size):
        label = rows[row]["name"]
        while size > 15 and d.textlength(label, font=font(size, "SemiBold")) > width:
            size -= 1
        text(x, y, fit(d, label, font(size, "SemiBold"), width), size, "SemiBold")

    def jump(box, tab, day):
        c.zone(box, a="habits_view", view=tab, day=day.isoformat())

    def cell(box, key, day):
        old = value(log, key, day)
        c.zone(box, a="habits_mark", id=key, day=day.isoformat(),
               before=old or "clear", mark="clear" if old == mode else mode)
        return old

    if not keys:
        text(446, 269, "No habits yet", 28, "Bold", "mm")
        text(446, 316, "Add a habit in Kindle Studio under Settings.", 19, anchor="mm")
        return c.finish()

    progress_day = end if view == "day" else today
    done = sum(value(log, key, progress_day) == "done" for key in keys)
    rest = sum(value(log, key, progress_day) == "skip" for key in keys)
    total = len(keys) - rest
    tx = int(c.title_end) + 20
    when = "today" if progress_day == today else progress_day.strftime("%d %b")
    label = f"{done}/{total} {when}" if total else "Rest day"
    text(tx, 29, label, 17, "SemiBold")
    start = tx + int(d.textlength(label, font=font(17, "SemiBold"))) + 12
    width = min(138, int(c.header_right) - start - 16)
    if width > 40 and total:
        for i in range(total):
            x = start + i * width // total
            d.rectangle((x, 23, start + (i+1)*width//total - 3, 35),
                        outline=0, fill=0 if i < done else 255)

    # Navigation uses whole rows and absolute dates, including across month boundaries.
    for i, (tab, title) in enumerate(VIEWS.items()):
        x = left + 108*i
        if tab == view == "day" and end != today:
            title = "Day"
        text(x+52, 85, title, 19, "Bold" if tab == view else "Medium", "mm")
        if tab == view:
            d.rectangle((x, 108, x+104, 112), fill=0)
        jump((x, 58, x+107, 111), tab, today)
    if view == "month":
        first = end.replace(day=1)
        last = end.replace(day=calendar.monthrange(end.year, end.month)[1])
        caption = end.strftime("%B %Y")
        prev, nxt = first - ONE_DAY, last + ONE_DAY
    elif view == "week":
        first = end - 6*ONE_DAY
        caption = f"{first.day} " + (first.strftime("%b ") if first.month != end.month else "")
        caption += f"– {end.day} " + end.strftime("%b %Y")
        prev, nxt = end - 7*ONE_DAY, end + 7*ONE_DAY if end < today else None
    else:
        caption = end.strftime("%a, %d %b %Y")
        prev, nxt = end - ONE_DAY, end + ONE_DAY
    text(618, 85, caption, 18, "SemiBold", "mm")
    jump((509, 58, 727, 111), view, today)
    for x, side, dest in ((477, -1, prev), (754, 1, nxt)):
        enabled = dest and dest.year >= 1900 and (dest <= today or view == "week")
        d.line((x-side*5, 76, x+side*4, 85, x-side*5, 94), fill=0 if enabled else 185, width=3)
        jump((x-26, 58, x+26, 111), view, min(today, dest) if enabled else end)
    d.line((left, 112, right, 112), fill=0)

    if view == "day":
        # Two six-row columns leave a large, forgiving target for every check-in.
        height = min(84, 421 // ((len(keys)+1)//2))
        for i, key in enumerate(keys):
            x, y = left + 348*(i % 2), 114 + height*(i//2)
            mid = y + height//2
            mark = cell((x, y, x+328, y+height-1), key, end)
            d.rounded_rectangle((x+5, mid-15, x+35, mid+15), 5, outline=0, width=2,
                                fill=0 if mark == "done" else 255)
            symbol(d, x+20, mid, mark, 10, 255 if mark == "done" else 0)
            name(x+51, mid-10, i, 275, 20)
            run = streak(log, key, end)
            for j in range(7):
                day = end - (6-j)*ONE_DAY
                v = value(log, key, day)
                xx = x+52+j*16
                if v in ("miss", "skip"):
                    symbol(d, xx+5, mid+16, v, 5)
                else:
                    d.rectangle((xx, mid+11, xx+10, mid+21), outline=0 if day == end else 125,
                                fill=0 if v else 255)
            if run:
                text(x+177, mid+15, f"{run}-day streak", 15, "Medium", ink=45)
            if i+2 < len(keys):
                d.line((x, y+height-1, x+327, y+height-1), fill=165)

    elif view == "week":
        days = [first+i*ONE_DAY for i in range(7)]
        text(left+4, 135, "Habit", 16, "Bold")
        text(763, 135, "Done", 15, "Bold", "mm")
        for j, day in enumerate(days):
            x = 340 + 57*j
            if day == today:
                d.rectangle((x, 114, x+56, 153), fill=0)
            ink = 255 if day == today else 0
            text(x+28, 123, day.strftime("%a"), 14, "SemiBold", "mm", ink)
            text(x+28, 142, str(day.day), 17, "Bold", "mm", ink)
            jump((x, 114, x+56, 153), "day", day)
        d.line((left, 154, right, 154), fill=0)
        height = min(53, 384//len(keys))
        for i, key in enumerate(keys):
            y = 155+i*height
            mid = y+height//2
            name(left+4, mid, i, 222, 17)
            n = 0
            for j, day in enumerate(days):
                x = 340 + 57*j
                mark = cell((x, y, x+56, y+height-1), key, day)
                n += mark == "done"
                if mark:
                    symbol(d, x+28, mid, mark, 10)
                elif day == today:
                    d.rounded_rectangle((x+18, mid-10, x+38, mid+10), radius=3, outline=0, width=2)
                else:
                    d.ellipse((x+26, mid-2, x+30, mid+2), fill=110)
            text(763, mid, str(n), 17, "Bold", "mm")
            d.line((left, y+height-1, right, y+height-1), fill=165)
        for x in (339, 739):
            d.line((x, 114, x, 154+len(keys)*height), fill=65)
    else:
        # Month is a read-only overview. A broad seven-day band opens the editable grid.
        days = [first+i*ONE_DAY for i in range(last.day)]
        grid = 317
        week_width = 106 if len(days) == 28 else 90
        centers = []
        height = min(53, 384//len(keys))
        bottom = 154 + len(keys)*height
        text(left+3, 134, "Habit", 16, "Bold")
        text(767, 134, "Done", 14, "Bold", "mm")
        for start in range(0, len(days), 7):
            stop = min(start+7, len(days))
            x = grid + (start//7)*week_width
            x2 = x + week_width if stop < len(days) else 741
            centers.extend(x + int((j+.5)*(x2-x)/(stop-start)) for j in range(stop-start))
            label = f"{start+1}–{stop}" if stop-start > 1 else str(stop)
            enabled = days[start] <= today
            text((x+x2)//2, 134, label, 15, "SemiBold", "mm", 0 if enabled else 140)
            d.line((x, 114, x, bottom), fill=70)
            jump((x, 114, x2-1, bottom), "week" if enabled else "month",
                 min(today, days[stop-1]) if enabled else end)
        d.line((x2, 114, x2, bottom), fill=70)
        d.line((left, 154, right, 154), fill=0)
        for i, key in enumerate(keys):
            y, n = 155 + i*height, 0
            mid = y+height//2
            name(left+3, mid, i, 199, 16)
            for j, day in enumerate(days):
                x = centers[j]
                mark = value(log, key, day)
                n += mark == "done"
                if mark == "done":
                    d.rectangle((x-4, mid-5, x+4, mid+5), fill=0)
                elif mark:
                    symbol(d, x, mid, mark, 5)
                elif day == today:
                    d.rectangle((x-4, mid-6, x+4, mid+6), outline=0, width=2)
                elif day < today:
                    d.rectangle((x-1, mid-1, x+1, mid+1), fill=110)
            text(767, mid, str(n), 17, "Bold", "mm")
            d.line((left, y+height-1, right, y+height-1), fill=165)
        text(120, 568, "Tap a week to edit", 17, "SemiBold")
        d.rectangle((335, 562, 346, 574), fill=0)
        text(356, 568, "Done", 16)
        symbol(d, 446, 568, "miss", 9)
        text(461, 568, "Missed", 16)
        symbol(d, 565, 568, "skip", 8)
        text(582, 568, "Rest", 16)
        d.ellipse((669, 566, 673, 570), fill=90)
        text(685, 568, "Unmarked", 16)
        return c.finish()

    for i, (mark, title) in enumerate(MARKS.items()):
        x = left + 136*i
        active = mark == mode
        ink = 255 if active else 0
        d.rounded_rectangle((x, 546, x+126, 591), radius=8, outline=0, width=2,
                            fill=0 if active else 255)
        symbol(d, x+24, 569, mark, 9, ink)
        text(x+43, 568, title, 17, "SemiBold", ink=ink)
        c.zone((x, 541, x+132, 599), a="habits_mode", mode=mark)
    text(780, 568, "Tap again to clear", 17, anchor="rm")
    return c.finish()
