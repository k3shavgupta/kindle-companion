-- From the project root: luajit tests/test_display.lua
-- Run in a separate Lua process. Stub the UI, network and power controls.
local function noop() end
local function new(_, t) return t end
local tasks, redraws, messages, requests, locks = {}, 0, 0, 0, 0
local width, height = 600, 800
local ui = {
    scheduleIn = function(_, delay, f) tasks[f] = delay end,
    unschedule = function(_, f) tasks[f] = nil end,
    show = function(_, widget) if widget.text then messages = messages + 1 end end,
    close = noop,
    -- Tap feedback repaints only its own area. Count whole-screen redraws.
    setDirty = function(_, _, _, area) if not area then redraws = redraws + 1 end end,
    forceRePaint = noop,
}
local function fire(f)
    assert(tasks[f], "missing timer")
    tasks[f] = nil
    f()
end
for _, name in ipairs({
    "datastorage", "luasettings", "ui/geometry", "ui/gesturerange",
    "ui/widget/infomessage", "ui/widget/imagewidget", "ui/widget/container/inputcontainer",
    "ui/widget/multiinputdialog", "ui/network/manager", "dispatcher", "libs/libkoreader-lfs",
    "util", "ffi/util",
}) do package.loaded[name] = { new = new } end
package.loaded["ui/widget/container/widgetcontainer"] = { extend = new }
package.loaded["device"] = {
    isKindle = function() return true end,
    isTouchDevice = function() return true end, hasKeys = noop,
    screen = { getWidth = function() return width end, getHeight = function() return height end },
}
package.loaded["ui/renderimage"] = { renderImageFile = function() return {} end }
package.loaded["ui/uimanager"] = ui
package.loaded["logger"] = { info = noop, dbg = noop, warn = noop, err = noop }
package.loaded["gettext"] = function(s) return s end

local p = dofile(arg[1] or "kindle/trmnl.koplugin/main.lua")
p.settings = { refresh_type = "ui", refresh_interval = 60, show_notifications = true }
p.retry_manager = { reset = noop, increment = function() return 120 end }
p.saveSettings = noop
p.refresh_task = function() p:fetchAndDisplay() end
local connected = true
os.execute = noop
io.popen = function()
    return { read = function() return connected and "CONNECTED" or "OFF" end, close = noop }
end
p.setAwake = function(_, on) locks = locks + (on and 1 or -1) end
p._performFetch = function()
    requests = requests + 1
    p:finalizeFetchSuccess("note-123.png")
end

for _ = 1, 6 do p:fetchAndDisplay() end
fire(p.pending_fetch)
assert(requests == 1 and redraws == 1 and next(tasks) == nil)
p:fetchAndDisplay()
fire(p.pending_fetch)
assert(requests == 2 and redraws == 1 and messages == 0 and locks == 0)
p:finalizeFetchSuccess("note-456.png")
assert(redraws == 2)
width, height = height, width
p:finalizeFetchSuccess("note-456.png")
assert(redraws == 3)
p:fetchAndDisplay()
local late = p.pending_fetch
p.image_widget.onGestureClose()
late()
assert(not p.image_widget and requests == 2 and next(tasks) == nil)

p:startAutoRefresh()
fire(p.pending_fetch)
assert(locks == 1 and tasks[p.refresh_task] == 60 and redraws == 4)
fire(p.refresh_task)
fire(p.pending_fetch)
assert(redraws == 4 and tasks[p.refresh_task] == 60)
p.dash_wifi_off = true
p:finalizeFetchSuccess("note-123.png")
assert(tasks[p.wifi_off_task])
p.image_widget.onGestureClose()
assert(locks == 0 and not p.auto_refresh_enabled and next(tasks) == nil)
connected = false
p.dash_wifi_off = false
for _ = 1, 6 do p:fetchAndDisplay() end
assert(#p.wifi_cbs == 1 and tasks[p.wifi_poll] == 1)
local ready = p.wifi_cbs[1]
fire(p.wifi_poll)
assert(#p.wifi_cbs == 1)
connected = true
fire(p.wifi_poll)
assert(not p.wifi_poll and tasks[p.pending_fetch] == 2)
p:onSuspend()
ready(true)
assert(next(tasks) == nil and not p.pending_fetch)
connected = false
p:fetchAndDisplay()
p:onSuspend()
assert(next(tasks) == nil and not p.wifi_poll and #p.wifi_cbs == 0)
p:fetchAndDisplay()
for _ = 1, 60 do fire(p.wifi_poll) end
assert(not p.pending_fetch and not p.wifi_poll and next(tasks) == nil)
connected = true
p:fetchAndDisplay()
fire(p.pending_fetch)
assert(redraws == 5 and locks == 0)
print("PASS: tap bursts, cached polls, changed content, rotation, exit, sleep, power and Wi-Fi retries")

-- A normal tap stays in the dashboard. A hold selects the saved OPDS item,
-- even if it moves down the list. Neither gesture may follow a URL in a zone.
local action, selected, after_close
local aviato = {text="Aviato", url="http://local.test/opds"}
local browser = {
    item_table={{text="Downloads"}, {text="Other", url="http://other.test/"}, aviato},
    onMenuSelect=function(_, item) selected = item end,
}
ui.nextTick = function(_, f) after_close = f end
p.sendAction = function(_, params) action = params end
p.ui = {opds={onShowOPDSCatalog=function(self) self.opds_browser = browser end}}
local zones = {{x=0.875, y=0.885, w=0.125, h=0.115, a="show", screen="books"}}
local books = {pos={x=width*0.94, y=height*0.94}}
p:startAutoRefresh()
fire(p.pending_fetch)
p:finalizeFetchSuccess("note-123.png", zones)
p.image_widget:onGestureTap(nil, books)
assert(action.a=="show" and action.screen=="books" and not after_close)
p.image_widget:onGestureClose(nil, books)
assert(not p.image_widget and not p.auto_refresh_enabled and locks==0 and next(tasks)==nil)
assert(after_close and not selected)
after_close()
assert(selected==aviato)
selected, after_close = nil, nil
local before = messages
browser.item_table[3] = nil
p:openAviatoCatalog()
assert(not selected and messages==before+1)
p.ui.opds = nil
p:finalizeFetchSuccess("note-123.png", zones)
p.image_widget:onGestureClose(nil, books)
assert(p.image_widget and messages==before+2)
p.image_widget:onGestureClose(nil, {pos={x=100, y=100}})
assert(not p.image_widget and not after_close)
print("PASS: Books tap, native Aviato hold, missing catalog, missing plugin and ordinary hold")

-- "Fetch screen now" in the menu turns a stopped dashboard on. Once it runs,
-- the same item only fetches.
local item = p:createFetchMenuItem()
assert(not p.auto_refresh_enabled and p.settings.dashboard_enabled == false)
item.callback()
assert(p.auto_refresh_enabled and p.settings.dashboard_enabled == true and locks == 1)
fire(p.pending_fetch)
assert(tasks[p.refresh_task])
item.callback()
assert(p.auto_refresh_enabled and locks == 1)
p:stopAutoRefresh()
assert(locks == 0 and next(tasks) == nil)
print("PASS: menu fetch starts a stopped dashboard")
