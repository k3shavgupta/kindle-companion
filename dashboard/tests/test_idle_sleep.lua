-- Run from the installed KOReader folder with LuaJIT; pass the patch file as arg[1].
-- Run real AutoSuspend logic on an isolated clock with no power or settings writes.
local hooks, saved, tasks = {}, {}, {}
local clock, count, flushes, charging, full = 0, 0, 0, true, false
local function noop() end
local function yes() return true end
local power = {
    isCharging=function() return charging end,
    isCharged=function() return full end,
    resetT1Timeout=function() assert(not charging or full) end,
}
local ui = {
    getElapsedTimeSinceBoot=function() return clock end,
    scheduleIn=function(_, delay, fn) tasks[fn]=clock+delay end,
    unschedule=function(_, fn) tasks[fn]=nil end,
    suspend=function() count=count+1 end,
    event_hook={ registerWidget=noop },
}
local device = { isKindle=yes,canSuspend=yes,canPowerOff=noop,canStandby=noop,
    hasAuxBattery=noop, getPowerDevice=function() return power end }
local loaded=package.loaded
loaded["device"],loaded["ui/uimanager"],loaded["pluginshare"]=device,ui,{}
loaded["ui/time"]={to_number=function(n) return n end,format_time=noop}
loaded["userpatch"]={registerPatchPluginFunc=function(name,fn) hooks[name]=fn end}
loaded["logger"]={info=noop,dbg=noop}
loaded["ui/widget/container/widgetcontainer"]={extend=function(_,t) return t end}
for _,m in ipairs{"optmath","ui/network/manager","datetime","gettext","ffi/util"} do loaded[m]={} end
G_reader_settings = {
    isTrue=function(_,key) return saved[key]==true end,
    saveSetting=function(_,key,value) saved[key]=value end,
    readSetting=function(_,key,default) return saved[key] or default end,
    flush=function() flushes=flushes+1 end,
}
dofile(arg[1])
assert(saved.auto_suspend_timeout_seconds==600 and flushes==1)
local trmnl={setAwake=function() error("dashboard lock") end}
hooks.trmnl(trmnl)
trmnl:setAwake(true)
trmnl:setAwake(false)
local a=dofile("plugins/autosuspend.koplugin/main.lua")
a:init() -- registration occurs after the first init on this KOReader build
hooks.autosuspend(a)
assert(tasks[a.task]==600)
local function fire(t)
    assert(tasks[a.task]==t)
    clock=t
    tasks[a.task]=nil
    a.task()
end
clock=145
a:onInputEvent()
fire(600)
assert(count==0)
fire(745)
assert(count==1)
-- In USB drive mode the Kindle ignores the request. The NotCharging
-- event on unplug must arm a fresh timer even without a preceding Resume.
assert(not tasks[a.task])
clock=750
charging=false
a:onInputEvent()
a:onNotCharging()
assert(tasks[a.task]==1350)
fire(1350)
assert(count==2)
a:onSuspend()
assert(not tasks[a.task])
clock=1400
a:onInputEvent()
a:onResume()
assert(tasks[a.task]==2000)
fire(2000)
assert(count==3)
clock=2100
a:onInputEvent()
a:_start()
charging,full=true,true
fire(2700)
assert(count==4)
full=false
loaded.pluginshare.pause_auto_suspend=true
a:_start()
fire(3300)
assert(count==4)
loaded.pluginshare.pause_auto_suspend=nil
device.screen_saver_mode=true
fire(3900)
assert(count==4)
device.screen_saver_mode=nil
-- A freeze seen on a real Kindle: full battery on USB, it refuses to sleep, and the
-- t1 timer comes due while idle past the timeout. It must never book itself in the past.
for _, state in ipairs{ {true,true}, {false,false}, {true,false} } do
    charging,full=state[1],state[2]
    clock=clock+100
    a:onInputEvent()
    tasks[a.kindle_task]=nil
    a.last_t1_reset_time=clock
    a:_schedule_kindle()
    local began,runs=clock,0
    while tasks[a.kindle_task] and clock<began+3600 do
        clock,tasks[a.kindle_task]=tasks[a.kindle_task],nil
        a.kindle_task()
        assert(not tasks[a.kindle_task] or tasks[a.kindle_task]>clock,"t1 timer booked in the past: KOReader freezes")
        runs=runs+1
        assert(runs<100)
    end
    -- After a touch it goes back to resetting t1 as before.
    a:onInputEvent()
    a.last_t1_reset_time=clock-1000
    a.kindle_task()
    assert(charging and not full or a.last_t1_reset_time==clock)
end
saved.auto_suspend_timeout_seconds=720
dofile(arg[1])
assert(saved.auto_suspend_timeout_seconds==720 and flushes==1)
print("PASS: charging, USB unplug after blocked sleep, battery, full, input resets, suspend, resume, locks, settings, no t1 freeze")
