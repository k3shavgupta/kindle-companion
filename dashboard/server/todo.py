"""One task list shared by Kindle, Today and Studio. Caller holds server.LOCK."""
from datetime import date, timedelta
from math import cos, sin, pi

TABS = ("Open", "Later", "Done")
PAGE_SIZE = 5


def groups(state, day):
    rows = {key: [] for key in TABS}
    for task in reversed(state["tasks"]):
        key = "Done" if task.get("done") else "Later" if task.get("due", "") > day else "Open"
        rows[key].append(task)
    for key in ("Open", "Later"):
        rows[key].sort(key=lambda t: (not t.get("star"), t.get("due") or day))
    rows["Done"].sort(key=lambda t: t["done"], reverse=True)
    return rows


def update(state, body, day):
    """Validate before mutating. Absolute values make repeated taps harmless."""
    if not isinstance(body, dict):
        return False
    tasks = state["tasks"]
    if body.get("clear_done") is True:
        tasks[:] = [t for t in tasks if not t.get("done")]
        return True
    if "remove" in body:
        tasks[:] = [t for t in tasks if t["id"] != body["remove"]]
        return True
    new = "add" in body
    task = ({"id": f"t{state['next_id']}", "done": None} if new else
            next((t for t in tasks if t["id"] == body.get("id")), None))
    if task is None:
        return False
    fields = {}
    if new or "name" in body:
        name = body["add"] if new else body["name"]
        if not isinstance(name, str) or not name.strip():
            return False
        fields["name"] = " ".join(name.split())[:120]
    if "due" in body:
        value = body["due"]
        if not isinstance(value, str):
            return False
        try:
            fields["due"] = date.fromisoformat(value).isoformat() if value else ""
        except ValueError:
            return False
    for key in ("done", "star"):
        if key in body:
            if type(body[key]) is not bool:
                return False
            fields[key] = (day if body[key] else None) if key == "done" else body[key]
    if not fields:
        return False
    task.update(fields)
    if new:
        tasks.append(task)
        state["next_id"] += 1
    if state.get("todo_detail") and not any(t["id"] == state["todo_detail"] for t in tasks):
        state.pop("todo_detail", None)
    return True


def select(state, tab="Open", page=0):
    state.update(todo_tab=tab, todo_page=page)
    state.pop("todo_detail", None)


def tap(state, q, day):
    action = q["a"]
    if action == "todo_list":
        tab, page = q.get("tab"), str(q.get("page", "0"))
        if tab not in TABS or not page.isdecimal() or len(page) > 6:
            return False
        select(state, tab, int(page))
    elif action == "todo_detail":
        if not any(t["id"] == q.get("id") for t in state["tasks"]):
            return False
        state["todo_detail"] = q["id"]
    elif action == "todo_add":
        if not update(state, {"add": q.get("text")}, day):
            return False
        select(state)
        pos = next(i for i, t in enumerate(groups(state, day)["Open"]) if t is state["tasks"][-1])
        state["todo_page"] = pos // PAGE_SIZE
    elif action == "todo_due":
        if not update(state, {"id": q.get("id"), "due": q.get("due")}, day):
            return False
        select(state, "Later" if q["due"] > day else "Open")
    elif action in ("todo_star", "todo_done") and q.get("v") in ("0", "1"):
        if not update(state, {"id": q.get("id"), action[5:]: q["v"] == "1"}, day):
            return False
        state.pop("todo_detail", None)
    else:
        return False
    state["pin"] = "todo"
    return True


def star(d, x, y, on):
    pts = [(x + (16 if i % 2 == 0 else 7) * sin(pi*i/5),
            y - (16 if i % 2 == 0 else 7) * cos(pi*i/5)) for i in range(10)]
    d.polygon(pts, fill=0 if on else 255)
    d.line(pts + [pts[0]], fill=0, width=2, joint="curve")


def draw(c, state, day, font, wrap):
    d = c.d
    iso = day.isoformat()
    rows = groups(state, iso)
    tab = state.get("todo_tab", "Open")
    items = rows[tab]
    pages = max(1, (len(items) + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(state.get("todo_page", 0), pages - 1)
    detail = next((t for t in items if t["id"] == state.get("todo_detail")), None)
    center = 446

    def text(x, y, label, size=20, weight="Medium", anchor="lm", color=0):
        d.text((x, y), label, font=font(size, weight), anchor=anchor, fill=color)

    def date_label(value):
        when = date.fromisoformat(value)
        if when == day:
            return "Today"
        if when == day + timedelta(days=1):
            return "Tomorrow"
        return when.strftime("%d %b" if when.year == day.year else "%d %b %Y")

    if detail:
        task_id = detail["id"]
        c.chip((108, 74, 258, 126), "Back to list", size=19, a="todo_list", tab=tab, page=page)
        if detail.get("done"):
            text(784, 100, "Done · " + date_label(detail["done"]), anchor="rm")
        elif detail.get("due"):
            text(784, 100, "Due · " + date_label(detail["due"]), anchor="rm")
        # Keep the complete task visible, including long unbroken names.
        for size in (28, 26, 24, 22):
            lines = wrap(d, detail["name"], font(size, "SemiBold"), 660)
            if len(lines) * (size + 9) <= 216:
                break
        for j, line in enumerate(lines):
            text(112, 172 + (size+9)*j, line, size, "SemiBold")
        if not detail.get("done"):
            text(108, 378, "Schedule", 20, "SemiBold")
            for i, (label, offset) in enumerate((("Today", 0), ("Tomorrow", 1), ("In a week", 7), ("No date", None))):
                value = (day + timedelta(days=offset)).isoformat() if offset is not None else ""
                x = 108 + 171*i
                c.chip((x, 404, x+160, 459), label, on=value == detail.get("due", ""),
                       size=19, a="todo_due", id=task_id, due=value)
        c.chip((108, 498, 784, 565), "Reopen task" if detail.get("done") else "Mark as done",
               on=True, size=22, a="todo_done", id=task_id, v="0" if detail.get("done") else "1")
        return c.finish()

    for i, key in enumerate(TABS):
        x = 108 + i * 157
        text(x+73, 95, f"{key}  {len(rows[key])}", 21, "Bold" if key == tab else "Medium", "mm")
        if key == tab:
            d.rectangle((x+6, 126, x+140, 130), fill=0)
        c.zone((x, 63, x+150, 130), a="todo_list", tab=key)
    c.chip((595, 68, 784, 118), "+  New task", on=True, size=21,
           a="input", prompt="New task", act="todo_add")
    d.line((108, 130, 784, 130), fill=0)
    if not items:
        # An empty checklist illustration doubles as an add target.
        d.rounded_rectangle((413, 225, 479, 304), 8, outline=0, width=3)
        for y in (246, 265, 284):
            d.line((425, y, 429, y+4, 436, y-5), fill=0, width=3)
            d.line((443, y, 468, y), fill=0, width=2)
        message = {"Open": "Your list is clear", "Later": "Nothing scheduled yet", "Done": "No completed tasks yet"}
        hint = {"Open": "Tap + New task to get started.", "Later": "Tap a task name and choose a future date.",
                "Done": "Tap the box beside a task to finish it."}
        text(center, 352, message[tab], 30, "SemiBold", "mm")
        text(center, 398, hint[tab], 21, "Regular", "mm")
        if tab == "Open":
            c.zone((200, 210, 690, 440), a="input", prompt="New task", act="todo_add")
    start = page * PAGE_SIZE
    for i, task in enumerate(items[start:start+PAGE_SIZE]):
        y = 132 + i * 79
        mid = y + 39
        done = bool(task.get("done"))
        d.rounded_rectangle((122, mid-14, 150, mid+14), 5, outline=0, width=2, fill=0 if done else 255)
        if done:
            d.line((127, mid, 134, mid+7, 145, mid-7), fill=255, width=3)
        c.zone((105, y, 169, y+78), a="todo_done", id=task["id"], v="0" if done else "1")
        due = task.get("done") or task.get("due")
        # Only reserve the space the date needs, with a full character of padding.
        width = 530
        if due:
            late = not done and due < iso
            label = ("!  " if late else "") + date_label(due)
            emphasis = "Bold" if late else "Medium"
            width -= 22 + d.textlength(label, font=font(19, emphasis))
            text(705, mid, label, 19, emphasis, "rm")
        weight = "SemiBold" if task.get("star") else "Medium"
        lines = wrap(d, task["name"], font(23, weight), width, 2)
        for j, line in enumerate(lines):
            text(175, mid + j*30 - 15*(len(lines)-1), line, 23, weight, color=70 if done else 0)
        c.zone((170, y, 717, y+78), a="todo_detail", id=task["id"])
        star(d, 752, mid, task.get("star"))
        c.zone((718, y, 789, y+78), a="todo_star", id=task["id"], v="0" if task.get("star") else "1")
        if i < PAGE_SIZE - 1:
            d.line((108, y+78, 784, y+78), fill=155)
    d.line((108, 528, 784, 528), fill=0, width=2)
    if pages > 1:
        if page:
            c.chip((108, 540, 254, 590), "Previous", size=19, a="todo_list", tab=tab, page=page-1)
        text(center, 564, f"Page {page+1} of {pages}", 19, "Medium", "mm")
        if page+1 < pages:
            c.chip((638, 540, 784, 590), "Next", size=19, a="todo_list", tab=tab, page=page+1)
    elif items:
        text(center, 564, "Tap a checked box to reopen a task" if tab == "Done" else
             "Tap a name to schedule   ·   Star a task to pin it", 19, "Medium", "mm")
    return c.finish()
