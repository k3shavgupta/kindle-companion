-- Run with luajit tests/test_night_sleep.lua [main.lua]. A dashboard left open must let the
-- Kindle sleep in quiet hours, keep its picture, and wake for the morning refresh.
local function noop() end
local function new(_, t) return t end
local tasks, top, clock, awake, pressed = {}, nil, 1000000, nil, 0
local ui = {
    scheduleIn = function(_, delay, f) tasks[f] = delay end,
    unschedule = function(_, f) tasks[f] = nil end,
    getTopmostVisibleWidget = function() return top end,
    show = noop, close = noop, setDirty = noop, forceRePaint = noop,
}
for _, name in ipairs({ "datastorage", "luasettings", "ui/geometry", "ui/gesturerange", "ui/widget/infomessage",
    "ui/widget/imagewidget", "ui/widget/container/inputcontainer", "ui/widget/multiinputdialog",
    "ui/network/manager", "dispatcher", "libs/libkoreader-lfs", "util", "ffi/util", "ui/renderimage" }) do
    package.loaded[name] = { new = new }
end
package.loaded["ui/widget/container/widgetcontainer"] = { extend = new }
package.loaded["ui/uimanager"] = ui
package.loaded["logger"] = { info = noop, dbg = noop, warn = noop, err = noop }
package.loaded["gettext"] = function(s) return s end

-- KOReader's alarm queue and sleep screen, reduced to what the plugin uses
local alarms = {}
local manager = {
    addTask = function(_, seconds, f) alarms[#alarms + 1] = { at = clock + seconds, f = f } end,
    removeTasks = function(_, _, f)
        for i = #alarms, 1, -1 do if alarms[i].f == f then table.remove(alarms, i) end end
    end,
}
local device = {
    isKindle = function() return true end, isTouchDevice = function() return true end, hasKeys = noop,
    screen = { getWidth = noop, getHeight = noop }, wakeup_mgr = manager,
    getPowerDevice = function() return { toggleSuspend = function() pressed = pressed + 1 end } end,
}
package.loaded["device"] = device
local function own_setup(saver) saver.screensaver_type = "random_image" end
local saver = { setup = own_setup }
package.loaded["ui/screensaver"] = saver
local function sleeps_with(event) saver:setup(event); return saver.screensaver_type end

local p = dofile(arg[1] or "kindle/trmnl.koplugin/main.lua")
os.time = function() return clock end
os.execute = noop
p.settings = { refresh_interval = 1800 }
p.saveSettings = noop
p.retry_manager = { reset = noop, increment = function() return 120 end }
p.refresh_task = function() end
p.setAwake = function(_, on) awake = on end
p.finalizeFetchSuccess = function(self) self:scheduleNextRefresh() end
p.downloadImageIfNeeded = function() return "x.png" end
local reply
p.fetchScreenMetadata = function() return reply end
local function fetch(r) r.image_url = "x"; reply = r; p:_performFetch() end

p.auto_refresh_enabled, awake = true, true
p.image_widget = {}; top = p.image_widget

-- Daytime: stays awake, own sleep pictures, and the power button sets no alarm
fetch({ refresh_rate = 1800 })
assert(awake and not p.sleep_until and sleeps_with() == "random_image")
p:onSuspend()
assert(#alarms == 0, "a daytime sleep must not wake by itself")
print("PASS: daytime is unchanged")

-- 11 PM: the lock is released and the dashboard stays on screen
fetch({ refresh_rate = 28800, quiet = true })
assert(awake == false and p.sleep_until == clock + 28830)
assert(sleeps_with() == "disable")
assert(sleeps_with("poweroff") == "random_image", "power off keeps its own picture")
top = {}
assert(sleeps_with() == "random_image", "something covers the dashboard")
top = p.image_widget
-- A second night reply (a tap) moves the time without wrapping the sleep screen twice
clock = clock + 600
fetch({ refresh_rate = 28200, quiet = true })
assert(awake == false and p.sleep_until == clock + 28230)
-- Repeated Suspend events leave one alarm, at the morning refresh
p:onSuspend(); p:onSuspend()
assert(#alarms == 1 and alarms[1].at == p.sleep_until and next(tasks) == nil)
print("PASS: quiet hours release the lock, keep the picture and set one alarm")

-- Woken by hand at 2 AM: still allowed to sleep, morning refresh still booked
clock = clock + 9000
p:onResume()
assert(#alarms == 0 and awake == false and tasks[p.refresh_task] == p.sleep_until - clock)
p:onSuspend()
assert(#alarms == 1 and alarms[1].at == p.sleep_until)

-- The alarm presses the power button once; the resume fetches and stays awake again
clock = alarms[1].at + 15
alarms[1].f()
assert(pressed == 1)
p:onResume()
assert(awake and not p.sleep_until and #alarms == 0 and tasks[p.refresh_task] == 20)
assert(saver.setup == own_setup, "sleep pictures must come back")
print("PASS: woken by hand, then by the morning alarm")

-- Never slept (on the charger): the morning reply restores the lock by itself
fetch({ refresh_rate = 28800, quiet = true })
fetch({ refresh_rate = 1800 })
assert(awake and not p.sleep_until and saver.setup == own_setup)

-- Closing the dashboard at night cancels everything
fetch({ refresh_rate = 28800, quiet = true })
p:onSuspend(); p:stopAutoRefresh()
assert(#alarms == 0 and awake == false and not p.sleep_until and saver.setup == own_setup and next(tasks) == nil)
p:onSuspend()
assert(#alarms == 0)

-- A single fetch with the dashboard off changes nothing, and no alarm support is no crash
fetch({ refresh_rate = 28800, quiet = true })
assert(not p.sleep_until and saver.setup == own_setup)
p.auto_refresh_enabled, device.wakeup_mgr = true, nil
fetch({ refresh_rate = 28800, quiet = true })
p:onSuspend(); p:onResume()
-- Seconds before morning: the alarm is still late enough to be kept
device.wakeup_mgr = manager
clock = p.sleep_until - 5
p:onSuspend()
assert(alarms[1].at == clock + 180)
print("PASS: charger, closing at night, dashboard off, no alarm support, last-minute sleep")
