-- Run with luajit tests/test_one_tap.lua [main.lua]. One tap is one request, shown at once, in landscape.
local function noop() end
local function new(_, t) return t end
local tasks, shown, log, opened, texts = {}, {}, {}, {}, {}
local function note(what) log[#log + 1] = what end
local rotation, width, height = 0, 600, 800
local screen = {
    DEVICE_ROTATED_CLOCKWISE = 1, DEVICE_ROTATED_COUNTER_CLOCKWISE = 3,
    getWidth = function() return width end, getHeight = function() return height end,
    getRotationMode = function() return rotation end,
    setRotationMode = function(_, mode)
        if mode % 2 ~= rotation % 2 then width, height = height, width end
        rotation = mode
    end,
}
local ui = {
    scheduleIn = function(_, delay, f) tasks[f] = delay end,
    unschedule = function(_, f) tasks[f] = nil end,
    nextTick = function(_, f) f() end,
    show = function(_, w) shown[w] = true; if w.text then texts[#texts + 1] = w.text end end,
    close = function(_, w) shown[w] = nil; note("close@" .. rotation) end,
    setDirty = function(_, _, mode, area) note(mode .. (area and "-area" or "")) end,
    forceRePaint = function() note("paint") end,
    getTopmostVisibleWidget = noop,
}
for _, name in ipairs({ "datastorage", "luasettings", "ui/geometry", "ui/gesturerange", "ui/widget/infomessage",
    "ui/widget/imagewidget", "ui/widget/multiinputdialog", "ui/network/manager", "dispatcher" }) do
    package.loaded[name] = { new = new }
end
package.loaded["ui/network/manager"].afterWifiAction = noop
package.loaded["ui/widget/container/inputcontainer"] = { new = new, paintTo = function() note("image") end }
package.loaded["ui/widget/container/widgetcontainer"] = { extend = new }
package.loaded["libs/libkoreader-lfs"] = { attributes = function(f) return f == "/books/last.epub" and "file" or nil end }
package.loaded["util"] = { urlEncode = function(s) return s end }
package.loaded["ffi/util"] = { template = function(s, a) return (s:gsub("%%1", tostring(a))) end }
local dropped = 0
package.loaded["device"] = { screen = screen, input = { inhibitInputUntil = function() dropped = dropped + 1 end },
    isKindle = function() return true end, isTouchDevice = function() return true end, hasKeys = noop, hasBattery = noop }
package.loaded["ui/renderimage"] = {
    renderImageData = function(_, data, size, _, w, h) assert(#data == size); note("data " .. w .. "x" .. h); return {} end,
    renderImageFile = function(_, _, _, w, h) note("file " .. w .. "x" .. h); return {} end,
}
package.loaded["ui/uimanager"] = ui
local logged = {}
local function keep(...) for _, v in ipairs({...}) do logged[#logged + 1] = tostring(v) end end
package.loaded["logger"] = { info = keep, dbg = noop, warn = keep, err = keep }
package.loaded["gettext"] = function(s) return s end
package.loaded["mime"] = { unb64 = function(s) return "png:" .. s end }

-- A tiny Aviato: each request takes the next reply
local requests, replies = {}, {}
local http = { request = function(r)
    note("request")
    requests[#requests + 1] = r
    local reply = table.remove(replies, 1)
    if not reply then return nil, "timeout" end
    r.sink[1] = reply
    return 1, 200
end }
package.loaded["socket.http"], package.loaded["ssl.https"] = http, http
package.loaded["json"] = { decode = function(reply) return reply end }
package.loaded["socketutil"] = { table_sink = function(t) return t end, set_timeout = noop, reset_timeout = noop }
table.concat = (function(concat) return function(t, ...) return type(t[1]) == "table" and t[1] or concat(t, ...) end end)(table.concat)
local settings = { lastfile = "/books/last.epub" }
G_reader_settings = { readSetting = function(_, k) return settings[k] end, isTrue = function(_, k) return settings[k] == true end }

local p = dofile(arg[1] or "kindle/trmnl.koplugin/main.lua")
p.settings = { base_url = "http://aviato", api_key = "k", refresh_type = "ui", refresh_interval = 60, show_notifications = true }
p.retry_manager = { reset = noop, increment = function() return 120 end, getDelay = function() return 60 end, count = 0 }
p.saveSettings, p.setAwake, p.getRssi, p.getMacAddress = noop, noop, noop, noop
p.refresh_task = noop
p.ui = { openFile = function(_, f) opened[#opened + 1] = f end }
local connected = true
os.execute = noop
io.popen = function() return { read = function() return connected and "CONNECTED" or "OFF" end, close = noop } end

local zones = {
    { x = 0, y = 0, w = 0.1, h = 0.125, a = "show", screen = "quote" },
    { x = 0, y = 0.875, w = 0.115, h = 0.125, a = "back" },
    { x = 0.12, y = 0.1, w = 0.88, h = 0.7, a = "quote_next" },
}
local function reply(name, image) return { image_url = "http://aviato/img/x.png", filename = name, rotation = 90, zones = zones, image = image, ok = true } end
local function tap(x, y) log = {}; p.image_widget.onGestureTap(nil, nil, { pos = { x = x, y = y } }) end
local function sequence() return table.concat(log, " ") end

-- Opening turns the screen and asks for the picture inside the reply
replies = { reply("today-1", "A") }
p:_performFetch()
assert(rotation == 1 and width == 800 and p.image_widget.dimen.w == 800 and p.displayed_path == "today-1")
assert(#requests == 1 and requests[1].headers["X-Dash"] == "-" and requests[1].url == "http://aviato/api/display")

-- A tap inverts its own button and paints before the single request goes out
replies = { reply("quote-2", "B") }
tap(40, 40)
assert(#requests == 2 and requests[2].headers["X-Dash"] == "today-1", #requests)
assert(requests[2].url:find("/kindle/act?", 1, true) and requests[2].url:find("screen=quote", 1, true))
assert(sequence():find("^fast%-area paint request data 800x600"), sequence())
assert(p.displayed_path == "quote-2" and not p.pressed and dropped == 1)

-- Same picture again: nothing is redrawn except the button going back to normal
replies = { reply("quote-2") }
tap(40, 40)
assert(sequence() == "fast-area paint request ui-area" and #requests == 3, sequence())

-- The inverted area is part of painting, and a big area marks only the spot touched
local inverted
local bb = { invertRect = function(_, x, y, w, h) inverted = { x, y, w, h } end }
p:press(zones[1]); p.image_widget:paintTo(bb, 0, 0)
assert(inverted[1] == 0 and inverted[2] == 0 and inverted[3] == 80 and inverted[4] == 75)
p:release(); inverted = nil; p.image_widget:paintTo(bb, 0, 0)
assert(not inverted)
p:press(zones[3], { pos = { x = 799, y = 599 } })
assert(p.pressed.w == 66 and p.pressed.x + p.pressed.w <= 800 and p.pressed.y + p.pressed.h <= 600)
p:release()

-- No answer: the button goes back, the screen stays, and the message says what to do
texts, replies = {}, {}
tap(40, 40)
assert(not p.pressed and p.displayed_path == "quote-2" and texts[1]:find("Tap to try again", 1, true), texts[1])

-- Typed text is sent but never logged
logged, replies = {}, { reply("todo-3", "C") }
p:sendAction({ a = "todo_add", text = "secret" })
assert(requests[#requests].url:find("secret", 1, true) and not table.concat(logged, " "):find("secret", 1, true))

-- An older server only confirms the tap; the screen is then fetched on its own
local count = #requests
replies = { { ok = true }, reply("habits-4", "D") }
tap(40, 40)
assert(#requests == count + 2 and p.displayed_path == "habits-4")
print("PASS: one request per tap, instant feedback, unchanged picture, failure, private text, older server")

-- Wi-Fi is off: several taps wait as one
connected, count = false, #requests
for _ = 1, 3 do tap(40, 40) end
assert(p.acting and #p.wifi_cbs == 1 and #requests == count)
connected, replies = true, { reply("quote-5", "E") }
local poll = p.wifi_poll; tasks[poll] = nil; poll()
assert(#requests == count + 1 and not p.acting and p.displayed_path == "quote-5")
connected = false
tap(40, 40)
for _ = 1, 60 do poll = p.wifi_poll; tasks[poll] = nil; poll() end
assert(not p.acting and not p.pressed, "a tap must not stay stuck when Wi-Fi never returns")
connected = true

-- A save while the dashboard is up keeps the book's own rotation
local saved = {}
p.ui.document = { configurable = { rotation_mode = 1 } }
p.ui.doc_settings = { saveSetting = function(_, k, v) saved[k] = v end }
p:onSaveSettings()
assert(saved.copt_rotation_mode == 0 and p.ui.document.configurable.rotation_mode == 0)

-- Back to book: the screen turns back before the dashboard closes
tap(40, 580)
assert(rotation == 0 and width == 600 and not p.image_widget and log[#log] == "close@0" and #opened == 0)
saved = {}; p:onSaveSettings(); assert(next(saved) == nil)

-- With no book open it reopens the last one, unless that file is gone
for _, case in ipairs({ { "/books/last.epub", 1 }, { "/books/gone.epub", 1 } }) do
    p.ui.document, settings.lastfile, replies = nil, case[1], { reply("today-6", "F") }
    p:_performFetch(); assert(rotation == 1)
    tap(40, 580)
    assert(#opened == case[2] and rotation == 0)
end

-- Rotation 270 turns the other way; leaving KOReader restores it too
replies = { reply("today-7", "G") }; replies[1].rotation = 270
p:_performFetch(); assert(rotation == 3)
p:onCloseWidget(); assert(rotation == 0 and not p.image_widget)
print("PASS: Wi-Fi waits, book rotation, Back to book, last book and both landscape directions")

-- Lyrics use a short in-memory interval. Do not flush flash or keep this
-- interval on the next tab, even if the prior image did not change.
local writes = 0
p.saveSettings = function() writes = writes + 1 end
p.settings.refresh_interval = 1800
p.auto_refresh_enabled = true
for _, delay in ipairs({ 1, 1, 5, 1 }) do
    p:updateRefreshInterval({ live_lyrics = true, refresh_rate = delay })
    p:scheduleNextRefresh()
    assert(tasks[p.refresh_task] == delay and writes == 0 and p.settings.refresh_interval == 1800)
end
p:updateRefreshInterval({ refresh_rate = 1800 })
p:scheduleNextRefresh()
assert(tasks[p.refresh_task] == 1800 and writes == 0 and not p.lyrics_interval)
print("PASS: transient lyrics timer clears on exit without repeated settings writes")
