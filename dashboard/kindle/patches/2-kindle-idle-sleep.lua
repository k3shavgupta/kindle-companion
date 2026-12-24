-- Optional. Let the Kindle sleep after 10 idle minutes, even on the dashboard.
-- Goes in koreader/patches. Delete it to keep the dashboard awake again.
-- Tested on a Kindle 8th gen.
-- KOReader handles idle sleep in books, the file manager and the dashboard.
-- The timeout is set once; later menu changes win.
local Device = require("device")
if not Device:isKindle() then return end
local patch = require("userpatch")
local UIManager = require("ui/uimanager")
local share = require("pluginshare")
local time = require("ui/time")
local logger = require("logger")

if not G_reader_settings:isTrue("aviato_idle_sleep_installed") then
    G_reader_settings:saveSetting("auto_suspend_timeout_seconds", 600)
    G_reader_settings:saveSetting("aviato_idle_sleep_installed", true)
    G_reader_settings:flush()
end

-- The dashboard normally inhibits both powerd and AutoSuspend. Do not
-- acquire either lock, or release a lock held by another plugin.
patch.registerPatchPluginFunc("trmnl", function(plugin)
    plugin.setAwake = function() end
    logger.info("Idle sleep: dashboard follows KOReader timeout")
end)

patch.registerPatchPluginFunc("autosuspend", function(plugin)
    if plugin.aviato_idle_hook then return end
    local schedule, suspend = plugin._schedule, plugin.onSuspend
    if not schedule or not suspend then return end
    plugin.aviato_idle_hook = true

    -- The built-in timer skips charging. Reuse its clock, task and input
    -- events so refreshes don't reset inactivity or create another timer.
    -- Do not touch the Kindle T1 watchdog while plugged in.
    function plugin:_schedule(shutdown_only)
        local power = Device:getPowerDevice()
        if shutdown_only or not self:_enabled() or share.pause_auto_suspend
                or not power:isCharging() or power:isCharged() then
            return schedule(self, shutdown_only)
        end
        if self.going_to_suspend or Device.screen_saver_mode then return end
        local elapsed = time.to_number(UIManager:getElapsedTimeSinceBoot() - self.last_action_time)
        local left = self.auto_suspend_timeout_seconds - elapsed
        if left > 0 then
            UIManager:scheduleIn(left, self.task)
        else
            logger.info("Idle sleep: charging, requesting suspend after", math.floor(elapsed), "seconds")
            UIManager:suspend()
        end
    end

    -- KOReader bug: once idle longer than the timeout, its t1 timer books itself in the
    -- past, again and again, and KOReader never reads another tap. That happens when the
    -- Kindle refuses to sleep, for example on USB with a full battery. There is nothing
    -- to reset by then, so only look again in a minute.
    local reset_t1 = plugin._schedule_kindle
    if reset_t1 then
        function plugin:_schedule_kindle()
            local idle = time.to_number(UIManager:getElapsedTimeSinceBoot() - self.last_action_time)
            if self.kindle_task and self:_enabled() and idle >= self.auto_suspend_timeout_seconds then
                UIManager:scheduleIn(60, self.kindle_task)
                return
            end
            return reset_t1(self)
        end
    end

    function plugin:onSuspend()
        logger.info("Idle sleep: received Suspend")
        return suspend(self)
    end
    logger.info("Idle sleep: KOReader timeout", G_reader_settings:readSetting("auto_suspend_timeout_seconds"))
end)
