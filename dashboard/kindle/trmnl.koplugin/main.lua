--[[--
TRMNL Display Plugin for KOReader

Fetches and displays personalized screens from the TRMNL API.
Supports automatic periodic refresh, full-screen display, and WiFi management.
]]

local DataStorage = require("datastorage")
local Device = require("device")
local Geom = require("ui/geometry")
local GestureRange = require("ui/gesturerange")
local InfoMessage = require("ui/widget/infomessage")
local ImageWidget = require("ui/widget/imagewidget")
local InputContainer = require("ui/widget/container/inputcontainer")
local LuaSettings = require("luasettings")
local MultiInputDialog = require("ui/widget/multiinputdialog")
local NetworkMgr = require("ui/network/manager")
local RenderImage = require("ui/renderimage")
local Screen = Device.screen
local Input = Device.input
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local Dispatcher = require("dispatcher")
local lfs = require("libs/libkoreader-lfs")
local logger = require("logger")
local util = require("util")
local _ = require("gettext")
local T = require("ffi/util").template
local books_available, Books = pcall(require, "trmnlbooks")

--[[--
Retry Manager - handles exponential backoff for failed requests.
Implements: 60s, 120s, 240s, 480s, etc., capped at max_delay.
--]]
local RetryManager = {}
RetryManager.__index = RetryManager
RetryManager.BASE_DELAY = 60
RetryManager.MIN_DELAY = 60

function RetryManager:new(max_delay)
    local instance = {
        count = 0,
        max_delay = max_delay or 1800
    }
    setmetatable(instance, self)
    return instance
end

function RetryManager:getDelay()
    local delay = self.BASE_DELAY * (2 ^ self.count)
    return math.min(delay, math.max(self.max_delay, self.MIN_DELAY))
end

function RetryManager:increment()
    self.count = self.count + 1
    return self:getDelay()
end

function RetryManager:reset()
    self.count = 0
end

--[[--
Main plugin class extending WidgetContainer.
Provides lifecycle hooks (init, onSuspend, onResume) and menu integration.
]]
local TrmnlDisplay = WidgetContainer:extend {
    name = "trmnl",
    is_doc_only = false,

    settings = nil,
    settings_file = nil,

    refresh_task = nil,
    auto_refresh_enabled = false,
    image_widget = nil,
    last_image_filename = nil,
    pressed = nil,           -- area shown inverted while a tap is being answered
    acting = nil,            -- a tap is on its way to Aviato
    reading_rotation = nil,  -- KOReader's rotation before the dashboard turned the screen

    retry_manager = nil,
}

TrmnlDisplay.USER_AGENT = "trmnl-display/0.2.0-koreader"

TrmnlDisplay.CONSTANTS = {
    TIMING = {
        DEFAULT_REFRESH_INTERVAL = 1800,
    },
    FILES = {
        DEFAULT_IMAGE = "trmnl_screen.png",
        SCREENS_FOLDER = "trmnl-screens",
        API_KEY = "apikey.txt",
    }
}

TrmnlDisplay.default_settings = {
    api_key = nil,
    base_url = "http://SERVER_URL_HERE",
    refresh_interval = 1800,
    refresh_type = "ui",
    show_notifications = true,
    mac_header_name = nil,  -- Header name for MAC address (configurable for BYOS)
    mac_address = nil,  -- Manual MAC address override (nil = auto-detect)
}

--[[--
Plugin initialization - loads settings, initializes managers, and restores state.
]]
function TrmnlDisplay:init()
    if books_available and self.ui.document then Books:applyLayout(self.ui) end
    -- Scope keep-awake to dashboard mode. Preserve the reader's global preferences.
    self.settings_file = LuaSettings:open(DataStorage:getSettingsDir() .. "/trmnl.lua")
    self.settings = self.settings_file:readSetting("settings") or util.tableDeepCopy(self.default_settings)
    self.auto_refresh_enabled = self.settings_file:readSetting("auto_refresh_enabled") or false

    self.retry_manager = RetryManager:new(600)  -- Kindle dash: a failed fetch retries within 10 min, even on 3x-a-day

    -- Try auto-loading API key from file
    -- Kindle dash: server.txt (written by setup_kindle.py) wins over a server address saved by an older install
    local plugin_dir = self:getPluginDir()
    local sf = plugin_dir and io.open(plugin_dir .. "server.txt", "r")
    if sf then
        local url = (sf:read("*all") or ""):match("^%s*(.-)%s*$")
        sf:close()
        if url and url:match("^https?://") and url ~= self.settings.base_url then
            self.settings.base_url = url
            self:saveSettings()
            logger.info("TRMNL: server address loaded from server.txt", url)
        end
    end

    local file_api_key = self:loadApiKeyFromFile()
    if file_api_key then
        self.settings.api_key = file_api_key
        self:saveSettings()
        logger.info("TRMNL: API key auto-configured from file")
    end

    -- Must be instance-specific for UIManager to track properly
    self.refresh_task = function()
        self:fetchAndDisplay()
    end

    Dispatcher:registerAction("trmnl_fetch_now", {category="none", event="TrmnlFetch", title=_("TRMNL: Fetch now"), general=true})
    Dispatcher:registerAction("trmnl_start_interactive", {category="none", event="TrmnlStartInteractive", title=_("TRMNL: Start dashboard"), general=true})

    self:pinToTopOfTools()
    self.ui.menu:registerToMainMenu(self)

    -- Start at first launch, even if the quickstart document is still open.
    -- Holding to close leaves the user in reading mode until they choose Start.
    if self.auto_refresh_enabled or self.settings.dashboard_enabled ~= false then
        self.start_task = function() self:startAutoRefresh() end
        UIManager:scheduleIn(3, self.start_task)
    end
end

--[[--
Save settings to disk (called automatically on suspend/exit).
]]
function TrmnlDisplay:pinToTopOfTools()
    for _, order_module in ipairs({ "ui/elements/filemanager_menu_order", "ui/elements/reader_menu_order" }) do
        local tools = require(order_module).tools
        if tools[1] ~= "trmnl" then
            table.insert(tools, 1, "trmnl")
        end
    end
end

function TrmnlDisplay:onFlushSettings()
    if self.settings_file then
        self.settings_file:saveSetting("settings", self.settings)
        self.settings_file:saveSetting("auto_refresh_enabled", self.auto_refresh_enabled)
        self.settings_file:flush()
    end
end

function TrmnlDisplay:saveSettings()
    self:onFlushSettings()
end

function TrmnlDisplay:getPluginDir()
    local info = debug.getinfo(1, "S")
    local filepath = info.source:match("^@(.+)$")
    if filepath then
        return filepath:match("(.*/)")
    end
    return nil
end

--[[--
Load API key from apikey.txt in plugin directory (if present).
]]
function TrmnlDisplay:loadApiKeyFromFile()
    local plugin_dir = self:getPluginDir()
    if not plugin_dir then
        return nil
    end

    local apikey_path = plugin_dir .. self.CONSTANTS.FILES.API_KEY
    local file = io.open(apikey_path, "r")
    if not file then
        return nil
    end

    local content = file:read("*all")
    file:close()

    if not content or content == "" then
        return nil
    end

    local api_key = content:match("^%s*(.-)%s*$")
    if api_key and api_key ~= "" then
        logger.info("TRMNL: API key loaded from file")
        return api_key
    end

    return nil
end

--[[--
Get MAC address of the wireless network interface.

Uses FFI (Foreign Function Interface) to call POSIX system calls:
- getifaddrs(): Enumerate all network interfaces
- ioctl(SIOCGIWNAME): Check if interface is wireless
- ioctl(SIOCGIFHWADDR): Get hardware (MAC) address

@treturn string|nil MAC address (format: "XX:XX:XX:XX:XX:XX") or nil if not available
]]
function TrmnlDisplay:getMacAddress()
    local interfaces = {
        "wlan0",
        "wlan1",
        "mlan0",
    }
 
    for _, iface in ipairs(interfaces) do
        local path = "/sys/class/net/" .. iface .. "/address"
        local file = io.open(path, "r")
 
        if file then
            local mac = file:read("*l")
            file:close()
 
            if mac and mac ~= "" then
                mac = mac:upper()
 
                -- Ignore invalid/all-zero addresses
                if mac ~= "00:00:00:00:00:00" then
                    logger.info(
                        "TRMNL: Auto-detected MAC address:",
                        mac,
                        "interface:",
                        iface
                    )
                    return mac
                end
            end
        end
    end
 
    logger.info("TRMNL: No wireless interface MAC address found")
    return nil
end

--[[--
Read the Wi-Fi signal level from the kernel's wireless statistics.

@treturn number|nil Signal level in dBm, or nil when unknown
]]
function TrmnlDisplay:getRssi(path)
    local file = io.open(path or "/proc/net/wireless", "r")
    if not file then
        return nil
    end
    local stats = file:read("*a")
    file:close()

    -- Columns after the interface name: status, link quality, level, noise.
    local level = tonumber(stats:match("%w+:%s+%x+%s+[%d.]+%s+(%-?%d+)"))
    -- NOTE: older drivers (Kindle PW1) report dBm as an unsigned byte, which iwconfig maps the same way.
    if level and level >= 64 then
        level = level - 256
    end
    if level and level < 0 then
        return level
    end
    return nil
end

--============================================================================--
-- Network and API Methods
--
-- These methods handle:
-- - HTTP/HTTPS requests to TRMNL API
-- - JSON parsing
-- - Image downloads
-- - Error handling and retry logic
--============================================================================--

--[[--
Fetch screen metadata from TRMNL API.

Makes HTTP GET request to /api/display endpoint with headers:
- access-token: User's API key
- percent-charged: Device battery percentage
- png-width/png-height: Screen dimensions in pixels
- rssi: WiFi signal strength in dBm, when known
- battery-charging: whether the device is charging
- User-Agent: Plugin version string

@treturn table|nil Decoded JSON response table, or nil on error
]]
function TrmnlDisplay:fetchScreenMetadata(path)
    if not self.settings.api_key or self.settings.api_key == "" then
        return nil, "Please configure your TRMNL API key first"
    end

    -- LuaSocket libraries for HTTP/HTTPS requests
    local http = require("socket.http") -- HTTP protocol
    local https = require("ssl.https")  -- HTTPS/TLS protocol
    local JSON = require("json")        -- JSON parsing
    local socketutil = require("socketutil")

    -- The sink accumulates the response body into this table
    local sink = {}
    local request_url = self.settings.base_url .. (path or "/api/display")

    -- Get device information for API headers
    -- Device:hasBattery() checks if device has battery capability
    -- Device:getPowerDevice() returns power device object with getCapacity() method
    local percent_charged = "0"
    local battery_charging
    if Device:hasBattery() then
        local powerd = Device:getPowerDevice()
        percent_charged = tostring(powerd:getCapacity()) -- Returns 0-100 percentage
        -- NOTE: sent as 1 or 0 like TRMNL firmware; Terminus rejects any request where this header is not an integer.
        battery_charging = powerd:isCharging() and "1" or "0"
    end
    local rssi = self:getRssi()

    -- Screen:getWidth()/getHeight() return pixel dimensions
    -- TRMNL uses this to generate appropriately sized images
    local png_width = tostring(Screen:getWidth())
    local png_height = tostring(Screen:getHeight())

    -- Get MAC address: manual entry wins (if not empty), otherwise auto-detect
    local mac_address
    local manual_mac = self.settings.mac_address
    if manual_mac and manual_mac ~= "" then
        -- Manual MAC provided - use it
        mac_address = manual_mac
        logger.dbg("TRMNL: Using manual MAC address:", mac_address)
    else
        -- No manual MAC or empty string - try auto-detection.
        -- Staying nil drops the header from the table constructor below, which is
        -- what we want: claiming a made-up MAC is worse than claiming none.
        mac_address = self:getMacAddress()
        logger.dbg("TRMNL: Using MAC address:", mac_address or "(none detected)")
    end

    -- Get custom header name for MAC address
    local mac_header_name = self.settings.mac_header_name or "ID"

    -- A tap can carry a new task or a search, so log the address without its query.
    logger.info("TRMNL: Fetching screen from", (request_url:gsub("%?.*", "")))
    logger.dbg("TRMNL: Screen dimensions:", png_width, "x", png_height)

    -- Build HTTP request table (LuaSocket format)
    local request = {
        url = request_url,
        method = "GET",
        headers = {
            ["access-token"] = self.settings.api_key,  -- TRMNL API authentication
            -- The picture already on screen, so Aviato can leave it out of the reply.
            ["X-Dash"] = self.image_widget and self.displayed_path or "-",
            ["X-Books"] = books_available and Books:header(self.ui) or nil,
            ["X-Aviato-Reader"] = self.ui and self.ui.aviato and "1" or nil,
            ["percent-charged"] = percent_charged,     -- Device battery level
            ["png-width"] = png_width,                 -- Screen width in pixels
            ["png-height"] = png_height,               -- Screen height in pixels
            ["battery-charging"] = battery_charging,
            ["rssi"] = rssi and tostring(rssi),        -- Omitted when unknown; the server reads 0 as full strength
            [mac_header_name] = mac_address,           -- MAC address with custom header name
            ["User-Agent"] = self.USER_AGENT,          -- Plugin identification
        },
        sink = socketutil.table_sink(sink),            -- Response body stored in 'sink' table
        -- SSL/TLS configuration for HTTPS
        protocol = "any",                              -- Accept any SSL/TLS version
        options = { "all", "no_sslv2", "no_sslv3" },   -- Disable insecure SSL versions
        verify = "none",                               -- Skip certificate verification (required for Kindles with outdated cert stores)
    }

    -- Choose HTTP or HTTPS based on URL scheme
    local httpx = request_url:match("^https://") and https or http
    -- NOTE: requests block KOReader's UI, so a stalled server must not hold it for LuaSocket's 60 s default.
    socketutil:set_timeout(socketutil.LARGE_BLOCK_TIMEOUT, socketutil.LARGE_TOTAL_TIMEOUT)
    local success_code, status_code = httpx.request(request)
    socketutil:reset_timeout()

    logger.dbg("TRMNL: Success code:", success_code)
    logger.dbg("TRMNL: HTTP status code:", status_code)

    if not success_code or success_code ~= 1 then
        -- NOTE: on a transport failure LuaSocket returns the reason in place of the status.
        logger.err("TRMNL: Request failed:", status_code)
        return nil, T(_("Failed to reach the server: %1"), tostring(status_code))
    end

    if status_code ~= 200 then
        logger.err("TRMNL: API returned HTTP", status_code)
        local hint = ""
        if status_code == 401 or status_code == 403 then
            hint = ": check your API key in settings"
        elseif status_code == 404 then
            hint = ": check the base URL"
        end
        return nil, "Server returned HTTP " .. tostring(status_code) .. hint
    end

    local response_body = table.concat(sink)
    logger.dbg("TRMNL: Metadata bytes:", #response_body)

    local ok, response = pcall(JSON.decode, response_body)
    if not ok or not response then
        logger.err("TRMNL: Failed to parse JSON response")
        return nil, "The server's response is not JSON: check the base URL"
    end

    return response
end

function TrmnlDisplay:downloadImage(image_url, filepath)
    if image_url:sub(1, #self.settings.base_url + 5) ~= self.settings.base_url .. "/img/" then
        return false, "Unexpected image address"
    end
    local http = require("socket.http")
    local https = require("ssl.https")
    local socketutil = require("socketutil")

    logger.info("TRMNL: Downloading image from", image_url)

    local file = io.open(filepath, "wb")
    if not file then
        logger.err("TRMNL: Failed to open file for writing:", filepath)
        return false
    end

    local request = {
        url = image_url,
        redirect = false,
        sink = socketutil.file_sink(file),
        headers = {
            ["access-token"] = self.settings.api_key,
            ["User-Agent"] = self.USER_AGENT,
        },
        -- SSL/TLS configuration (same as API request)
        protocol = "any",
        options = { "all", "no_sslv2", "no_sslv3" },
        verify = "none", -- Skip certificate verification (required for Kindles)
    }

    local httpx = image_url:match("^https://") and https or http
    socketutil:set_timeout(socketutil.FILE_BLOCK_TIMEOUT, socketutil.FILE_TOTAL_TIMEOUT)
    local success_code, status_code = httpx.request(request)
    socketutil:reset_timeout()

    logger.dbg("TRMNL: Image download success code:", success_code)
    logger.dbg("TRMNL: Image download HTTP status:", status_code)

    if not success_code or success_code ~= 1 then
        logger.err("TRMNL: Image download failed:", status_code)
        os.remove(filepath)
        return false, tostring(status_code)
    end

    if status_code ~= 200 then
        logger.err("TRMNL: Image download failed - HTTP", status_code)
        os.remove(filepath)
        return false, "HTTP " .. tostring(status_code)
    end

    logger.info("TRMNL: Image downloaded successfully")
    return true
end

-- The dashboard is drawn in landscape. Turning KOReader's own screen while it is
-- open makes every menu and the keyboard follow it. Taps need no conversion.
function TrmnlDisplay:turnScreen(degrees)
    local mode = degrees == 270 and Screen.DEVICE_ROTATED_COUNTER_CLOCKWISE or Screen.DEVICE_ROTATED_CLOCKWISE
    if self.reading_rotation == nil then self.reading_rotation = Screen:getRotationMode() end
    if Screen:getRotationMode() ~= mode then Screen:setRotationMode(mode) end
end

function TrmnlDisplay:restoreScreen()
    if self.reading_rotation == nil then return end
    Screen:setRotationMode(self.reading_rotation)
    self.reading_rotation = nil
end

-- KOReader stores the screen's current rotation with the open book. Without this,
-- a save made while the dashboard is up would reopen the book sideways.
-- Runs after ReaderView and ReaderConfig, which are registered before plugins.
function TrmnlDisplay:onSaveSettings()
    local doc = self.ui and self.ui.document
    if self.reading_rotation == nil or not doc or not doc.configurable
            or G_reader_settings:isTrue("lock_rotation") then return end
    doc.configurable.rotation_mode = self.reading_rotation
    self.ui.doc_settings:saveSetting((self.ui.paging and "kopt" or "copt") .. "_rotation_mode", self.reading_rotation)
end

-- Every way out of the dashboard goes through here.
function TrmnlDisplay:closeImage(refresh)
    self.pressed = nil
    self:restoreScreen()  -- first, so the book is repainted the right way round
    if self.image_widget then
        UIManager:close(self.image_widget, refresh)
        self.image_widget = nil
    end
end

-- Show at once that a tap was felt, before any network request blocks the screen.
function TrmnlDisplay:press(zone, ges)
    if not self.image_widget then return end
    local w, h = Screen:getWidth(), Screen:getHeight()
    if zone and zone.w * zone.h < 0.2 then
        local x, y = math.floor(zone.x * w), math.floor(zone.y * h)
        self.pressed = Geom:new { x = x, y = y, w = math.floor((zone.x + zone.w) * w) - x, h = math.floor((zone.y + zone.h) * h) - y }
    elseif ges and ges.pos then
        -- A very large or empty area: mark the spot that was touched.
        local size = math.floor(math.min(w, h) / 9)
        self.pressed = Geom:new {
            x = math.max(0, math.min(w - size, math.floor(ges.pos.x - size / 2))),
            y = math.max(0, math.min(h - size, math.floor(ges.pos.y - size / 2))),
            w = size, h = size,
        }
    else
        return
    end
    UIManager:setDirty(self.image_widget, "fast", self.pressed)
    UIManager:forceRePaint()
end

function TrmnlDisplay:release()
    local area = self.pressed
    self.pressed = nil
    if area and self.image_widget then
        UIManager:setDirty(self.image_widget, "ui", area)
    end
end

function TrmnlDisplay:displayImage(image_path, data, rotation)
    -- NOTE: Keep old image visible while rendering new one
    -- Only close it if we successfully render the replacement
    -- This prevents empty screens during network/rendering errors

    local screen_width = Screen:getWidth()
    local screen_height = Screen:getHeight()
    if rotation then  -- a landscape picture
        screen_width, screen_height = math.max(screen_width, screen_height), math.min(screen_width, screen_height)
    end

    logger.info("TRMNL: Rendering image", image_path)

    local image_bb
    if data then  -- it came inside the reply: no file is written
        image_bb = RenderImage:renderImageData(data, #data, false, screen_width, screen_height)
    else
        image_bb = RenderImage:renderImageFile(
            image_path,
            true, -- enable caching
            screen_width,
            screen_height
        )
    end

    if not image_bb then
        logger.err("TRMNL: Failed to render image")
        return false
    end

    -- Close previous image widget only after successfully rendering new one
    if self.image_widget then
        UIManager:close(self.image_widget)
        self.image_widget = nil
    end
    if self.progress_box then
        UIManager:close(self.progress_box)
        self.progress_box = nil
    end
    self.pressed = nil
    if rotation then self:turnScreen(rotation) else self:restoreScreen() end

    local image = ImageWidget:new {
        image = image_bb,
        image_disposable = true,
        width = screen_width,
        height = screen_height,
        alpha = true,
    }

    -- Wrap in InputContainer to handle tap events
    self.image_widget = InputContainer:new {
        covers_fullscreen = true,
        dimen = {
            x = 0,
            y = 0,
            w = screen_width,
            h = screen_height,
        },
        image,
    }

    -- Part of painting, so a popup closing over the dashboard cannot leave it half inverted.
    self.image_widget.paintTo = function(widget, bb, x, y)
        InputContainer.paintTo(widget, bb, x, y)
        local area = self.pressed
        if area then bb:invertRect(area.x, area.y, area.w, area.h) end
    end

    self.image_widget.onGestureClose = function(_, _, ges)
        local zone = self:zoneAt(ges)
        local books = zone and zone.a == "show" and zone.screen == "books"
        if books and not (self.ui and self.ui.opds) then
            self:showError("Enable the OPDS plugin in KOReader to open the Aviato catalog.")
            return true
        end
        logger.info("TRMNL: Closing image via gesture")
        self.settings.dashboard_enabled = false
        if not self.auto_refresh_enabled then self:saveSettings() end
        self:stopAutoRefresh()
        self:closeImage("ui")
        if books then
            UIManager:nextTick(function() self:openAviatoCatalog() end)
        end
        return true
    end

    self.image_widget.onAnyKeyPressed = function(widget, _, key)
        if key and (key:match({ Input.group.PgFwd }) or key:match({ Input.group.PgBack })) then
            return widget.onGestureFetch()
        end
        return widget.onGestureClose()
    end

    self.image_widget.onGestureFetch = function()
        self:onTrmnlFetch()
        return true
    end

    if Device:isTouchDevice() then
        local function anywhere(ges)
            return { GestureRange:new { ges = ges, range = Geom:new { x = 0, y = 0, w = screen_width, h = screen_height } } }
        end
        -- Hold Books for KOReader's catalog. Holding elsewhere returns to reading.
        self.image_widget.ges_events = { GestureClose = anywhere("hold"), GestureTap = anywhere("tap") }
        self.image_widget.onGestureTap = function(_, _, ges)
            self:handleTap(ges)
            return true
        end
    end

    -- Register key events for non-touch devices
    if Device:hasKeys() then
        self.image_widget.key_events = {
            AnyKeyPressed = { { Input.group.Any } }
        }
    end

    -- Add widget to UIManager's display stack
    UIManager:show(self.image_widget)

    --[[--
    E-ink refresh optimization

    E-ink displays have several refresh modes with tradeoffs:
    - "ui": Balanced speed/quality (default)
    - "full": Slowest but best quality, clears ghosting
    - "flashui": With screen flash for better contrast
    - "partial": Fastest but may cause ghosting
    ]]
    local refresh_type = self.settings.refresh_type or "ui"
    if self.lyrics_interval and (self.displayed_path or ""):match("^lyrics%-")
            and refresh_type == "ui" then
        refresh_type = "partial"
    end
    logger.info("TRMNL: Applying refresh type:", refresh_type)

    -- UIManager:setDirty() marks widget for screen update with specified refresh mode
    -- This triggers the e-ink controller to redraw the widget's area
    UIManager:setDirty(self.image_widget, refresh_type)

    logger.info("TRMNL: Image displayed")
    return true
end

--============================================================================--
-- Helper Methods
--============================================================================--

--[[--
Smart notification system - shows informative messages without overwhelming.

Types: "error", "info", "success", "progress"
Can be toggled on/off via settings.show_notifications
@tparam string message Main message text
@tparam table opts Optional: {type, context, timeout, force}
]]
function TrmnlDisplay:notify(message, opts)
    opts = opts or {}
    local msg_type = opts.type or "info"
    local context = opts.context

    -- Always log, even if notifications disabled
    logger.info("TRMNL [" .. msg_type .. "]: " .. message)
    if context then
        logger.dbg("TRMNL Context: " .. context)
    end

    -- Skip showing notification if disabled (unless force = true)
    -- Always show errors though, they're important
    if not self.settings.show_notifications and msg_type ~= "error" and not opts.force then
        return
    end

    local timeout
    if opts.timeout then
        timeout = opts.timeout
    elseif msg_type == "error" then
        timeout = 5
    elseif msg_type == "progress" then
        timeout = 3
    else
        timeout = 2
    end

    local full_message = _(message)
    if context and context ~= "" then
        full_message = full_message .. "\n\n" .. context
    end

    local prefix = ""
    if msg_type == "error" then
        prefix = "⚠ "
    elseif msg_type == "success" then
        prefix = "✓ "
    elseif msg_type == "progress" then
        prefix = "⟳ "
    end

    local box = InfoMessage:new {
        text = prefix .. full_message,
        timeout = timeout,
    }
    if msg_type == "progress" then self.progress_box = box end  -- closed early when the screen arrives
    UIManager:show(box)
end

function TrmnlDisplay:showError(message, context)
    self:notify(message, { type = "error", context = context })
end

function TrmnlDisplay:showInfo(message)
    self:notify(message, { type = "info" })
end

function TrmnlDisplay:showProgress(message, context)
    self:notify(message, { type = "progress", context = context })
end

--[[--
Unschedule any pending refresh task.

Safely removes any scheduled refresh task.
Safe to call even if no task is scheduled.
]]
function TrmnlDisplay:unscheduleRefreshTask()
    if self.refresh_task then
        UIManager:unschedule(self.refresh_task)
        logger.dbg("TRMNL: Unscheduled refresh task")
    end
end

--[[--
Schedule the next refresh if auto-refresh is enabled.

Uses the last refresh rate the server sent to schedule the next fetch cycle.
Unschedules any existing pending task to prevent double-scheduling.
]]
function TrmnlDisplay:scheduleNextRefresh()
    if not self.auto_refresh_enabled then
        logger.info("TRMNL: Auto-refresh disabled, not scheduling")
        return
    end

    self:unscheduleRefreshTask()

    local interval = self.lyrics_interval or self.settings.refresh_interval or self.CONSTANTS.TIMING.DEFAULT_REFRESH_INTERVAL
    logger.info("TRMNL: Scheduling next refresh in", interval, "seconds")
    UIManager:scheduleIn(interval, self.refresh_task)
end

--[[--
Report a failed fetch. The retry itself was already booked by fetchAndDisplay.

@tparam string error_message User-friendly error description
]]
function TrmnlDisplay:handleFetchError(error_message, action)
    logger.err("TRMNL:", error_message, "(attempt", self.retry_manager.count, ")")
    self:release()
    if action then  -- nothing retries a tap by itself
        self:showError(T(_("%1. Tap to try again."), _(error_message)))
    elseif self.auto_refresh_enabled then
        self:showError(T(_("%1. Will retry in %2 seconds."), _(error_message), self.retry_manager:getDelay()))
    else
        self:showError(_(error_message))
    end
end

--[[--
Follow the refresh rate the server sends with each screen.

@tparam table response API response containing optional refresh_rate field
]]
function TrmnlDisplay:updateRefreshInterval(response)
    -- Never flush the settings file for each lyric or persist a one-second timer.
    self.lyrics_interval = nil
    if response.live_lyrics then
        self.lyrics_interval = math.max(0.65, tonumber(response.refresh_rate) or 1)
        return
    end
    if not response.refresh_rate then
        return
    end

    local new_interval = tonumber(response.refresh_rate)
    if new_interval and new_interval > 0 and new_interval ~= self.settings.refresh_interval then
        logger.info("TRMNL: Using server refresh rate:", new_interval, "seconds")
        self.settings.refresh_interval = new_interval
        self:saveSettings()
    end
end

--[[--
Download screen image if it has changed since last fetch.

Compares filename to detect changes. If unchanged, uses cached file.
If changed, downloads new image and updates cache tracking.
Automatically deletes old image file to prevent accumulation.

@tparam table response API response containing image_url and filename
@treturn string|nil Path to image file, or nil on download failure
]]
function TrmnlDisplay:setAwake(on)
    -- KOReader's own auto-suspend and auto-standby
    local ok, PluginShare = pcall(require, "pluginshare")
    if ok and PluginShare then
        PluginShare.pause_auto_suspend = on
        -- Same flag the Keep alive plugin sets. Without it, AutoSuspend keeps resetting the Kindle's t1 timer
        -- while preventScreenSaver is on, which KOReader notes "causes a crash" (the freezes we saw).
        PluginShare.keepalive = on
    end
    pcall(function()
        if on and not self.standby_prevented then
            UIManager:preventStandby(); self.standby_prevented = true
        elseif not on and self.standby_prevented then
            UIManager:allowStandby(); self.standby_prevented = false
        end
    end)
    -- The Kindle's own screensaver timer (what the Keep alive plugin does)
    if Device:isKindle() then
        os.execute("lipc-set-prop com.lab126.powerd preventScreenSaver " .. (on and "1" or "0") .. " >/dev/null 2>&1")
    end
    logger.info("TRMNL: keep awake", on)
end

-- Quiet hours. The server marks its night replies "quiet": nothing changes until
-- morning, so stop holding the Kindle awake. KOReader's normal auto-sleep (15
-- minutes after the last touch) then applies, and an alarm wakes it for the
-- morning refresh. Any other reply goes back to staying awake.
function TrmnlDisplay:setNight(seconds)
    local was_night = self.sleep_until ~= nil
    if seconds and self.auto_refresh_enabled then
        -- Half a minute late, so the server's quiet hours are over for certain
        self.sleep_until = os.time() + seconds + 30
        if not was_night then
            logger.info("TRMNL: quiet hours, the Kindle may sleep for", seconds, "seconds")
            self:keepPicture(true)
            self:setAwake(false)
        end
    elseif was_night then
        self.sleep_until = nil
        self:cancelAlarm()
        self:keepPicture(false)
        if self.auto_refresh_enabled then self:setAwake(true) end
    end
end

-- Sleep with the dashboard left on screen instead of a sleep picture. Changes
-- KOReader in memory only, never the saved sleep-screen setting.
function TrmnlDisplay:keepPicture(on)
    local ok, Screensaver = pcall(require, "ui/screensaver")
    if not ok then return end
    if on and not self.saved_setup then
        local setup = Screensaver.setup
        self.saved_setup = setup
        self.night_setup = function(saver, event, message)
            setup(saver, event, message)
            -- Only for sleep (event is nil), and only if nothing covers the dashboard
            if not event and self.image_widget and UIManager:getTopmostVisibleWidget() == self.image_widget then
                saver.screensaver_type = "disable"
            end
        end
        Screensaver.setup = self.night_setup
    elseif not on and self.saved_setup then
        if Screensaver.setup == self.night_setup then Screensaver.setup = self.saved_setup end
        self.saved_setup, self.night_setup = nil, nil
    end
end

function TrmnlDisplay:setAlarm()
    if not self.sleep_until or not Device.wakeup_mgr then return end
    self:cancelAlarm()  -- there can be several Suspend events before one Resume
    self.alarm_task = function()
        logger.info("TRMNL: morning alarm, waking the Kindle")
        Device:getPowerDevice():toggleSuspend()
    end
    -- The Kindle takes about a minute to fall asleep and drops an alarm already past.
    Device.wakeup_mgr:addTask(math.max(180, self.sleep_until - os.time()), self.alarm_task)
end

function TrmnlDisplay:cancelAlarm()
    if not self.alarm_task then return end
    if Device.wakeup_mgr then Device.wakeup_mgr:removeTasks(nil, self.alarm_task) end
    self.alarm_task = nil
end

function TrmnlDisplay:applyFrontlight(pct)
    if not pct or not Device:hasFrontlight() then return end
    local ok, err = pcall(function()
        local pd = Device:getPowerDevice()
        if pct <= 0 then
            pd:turnOffFrontlight()
        else
            local lo, hi = pd.fl_min or 0, pd.fl_max or 24
            local v = math.max(1, math.floor(lo + (hi - lo) * pct / 100 + 0.5))
            pd:setIntensity(v)
            if pd.isFrontlightOff and pd:isFrontlightOff() then pd:turnOnFrontlight() end
        end
    end)
    if not ok then logger.warn("TRMNL: frontlight change failed:", err) end
end

function TrmnlDisplay:whenOnline(cb)
    -- Kindle dash: KOReader's Kindle Wi-Fi code scans right after switching the radio on, finds nothing
    -- (wifid isn't up yet after sleep), calls it failed and switches Wi-Fi off again. Instead, switch the
    -- radio on and let the Kindle's own wifid rejoin the saved network, polling until it is connected.
    if not Device:isKindle() then return NetworkMgr:runWhenConnected(cb) end
    local function connected()
        local f = io.popen("lipc-get-prop com.lab126.wifid cmState 2>/dev/null")
        local st = f and f:read("*l") or ""
        if f then f:close() end
        return st == "CONNECTED"
    end
    if connected() and not self.wifi_waiting then return cb() end
    self.wifi_cbs = self.wifi_cbs or {}
    table.insert(self.wifi_cbs, cb)
    if self.wifi_waiting then return end
    self.wifi_waiting = true
    local enable = "lipc-set-prop com.lab126.cmd wirelessEnable 1; lipc-set-prop com.lab126.wifid enable 1"
    os.execute(enable .. " >/dev/null 2>&1")
    self:notify(_("Connecting to Wi-Fi..."), { type = "progress", timeout = 2 })
    local tries = 0
    local function poll()
        tries = tries + 1
        if connected() then
            logger.info("TRMNL: Wi-Fi connected after", tries, "s")
            self.wifi_waiting = false
            self.wifi_poll = nil
            local cbs = self.wifi_cbs; self.wifi_cbs = {}
            for i = 1, #cbs do cbs[i](true) end
            return
        end
        if tries % 15 == 0 then os.execute(enable .. " >/dev/null 2>&1") end  -- nudge again
        if tries >= 60 then
            logger.warn("TRMNL: Wi-Fi did not connect within 60 s; the booked retry will try again")
            self.wifi_waiting = false; self.wifi_cbs = {}
            self.wifi_poll = nil
            self.pending_fetch = nil
            self.acting = nil
            self:release()
            return
        end
        UIManager:scheduleIn(1, poll)
    end
    self.wifi_poll = poll
    UIManager:scheduleIn(1, poll)
end

-- A hold, suspend or exit must also cancel work waiting for Wi-Fi or a timer.
function TrmnlDisplay:cancelPendingWork()
    self:unscheduleRefreshTask()
    for _, key in ipairs({ "start_task", "pending_fetch", "wifi_poll", "wifi_off_task" }) do
        if self[key] then
            UIManager:unschedule(self[key])
            self[key] = nil
        end
    end
    self.wifi_waiting = false
    self.wifi_cbs = {}
    self.acting = nil
end

-- Use KOReader's own saved entry, authentication and network handling.
-- The dashboard cannot supply a URL, credentials or an arbitrary command.
function TrmnlDisplay:openAviatoCatalog()
    local ok, opened = pcall(function()
        local opds = self.ui.opds
        opds:onShowOPDSCatalog()
        local browser = opds.opds_browser
        for _, item in ipairs(browser.item_table) do
            if item.text == "Aviato" and item.url then
                browser:onMenuSelect(item)
                return true
            end
        end
        -- Leave the catalog chooser open if the user renamed the entry.
        return false
    end)
    if not ok then
        self:showError("Could not open the Aviato catalog. Try Search → OPDS catalog.")
    elseif not opened then
        self:showError("Aviato was not found. Choose your library from the catalog list.")
    else
        logger.info("TRMNL: Selected the Aviato OPDS catalog")
    end
end

function TrmnlDisplay:zoneAt(ges)
    if ges and ges.pos and self.zones then
        local x, y = ges.pos.x / Screen:getWidth(), ges.pos.y / Screen:getHeight()
        for _, z in ipairs(self.zones) do
            if x >= z.x and x <= z.x + z.w and y >= z.y and y <= z.y + z.h then
                return z
            end
        end
    end
end

-- "Back to book" closes the dashboard. After a restart no book is open yet, so
-- it reopens the last one.
function TrmnlDisplay:backToBook()
    self.image_widget.onGestureClose()
    if self.ui.document then return end
    local last = G_reader_settings:readSetting("lastfile")
    if last and lfs.attributes(last, "mode") == "file" then
        UIManager:nextTick(function() self.ui:openFile(last) end)
    end
end

function TrmnlDisplay:handleTap(ges)
    if self.acting then return end  -- one tap at a time
    local zone = self:zoneAt(ges)
    self:press(zone, ges)
    if not zone then
        return self:onTrmnlFetch()
    end
    if zone.a == "back" then return self:backToBook() end
    if self:openOnKindle(zone) then return self:release() end
    local params = {}
    for k, v in pairs(zone) do
        if k ~= "x" and k ~= "y" and k ~= "w" and k ~= "h" then params[k] = v end
    end
    self:sendAction(params)
end

-- Taps the Kindle answers itself: AI tools, books and typing. Returns true if it did.
function TrmnlDisplay:openOnKindle(zone)
    if zone.a == "show" and zone.screen == "lyrics" then
        require("trmnllyrics").open(self)
        return true
    end
    if zone.a == "reader_library" or zone.a == "reader_claude" or zone.a == "reader_paper" or zone.a == "reader_revision" or zone.a == "reader_ask" or zone.a == "reader_memory" or zone.a == "reader_scout" then
        local reader = self.ui and self.ui.aviato
        if reader then reader:dashboard(zone.a, zone.length) else self:showError("Enable Aviato Reader and restart KOReader.") end
        return true
    end
    if zone.a == "book_open" then
        if books_available then Books:open(self, zone) else self:showError("Hold Books to open the Aviato catalog.") end
        return true
    end
    if zone.a == "input" then
        local InputDialog = require("ui/widget/inputdialog")
        local dialog
        dialog = InputDialog:new{
            title = zone.prompt or _("Add"),
            buttons = {{
                { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
                { text = zone.act == "books_search" and _("Search") or _("Save"), is_enter_default = true, callback = function()
                    local text = dialog:getInputText()
                    UIManager:close(dialog)
                    if text and text ~= "" then
                        self:sendAction({ a = zone.act or "add", text = text })
                    end
                end },
            }},
        }
        UIManager:show(dialog)
        dialog:onShowKeyboard()
        return true
    end
    return false
end

function TrmnlDisplay:sendAction(params)
    local parts = {}
    for k, v in pairs(params) do
        table.insert(parts, util.urlEncode(tostring(k)) .. "=" .. util.urlEncode(tostring(v)))
    end
    local path = "/kindle/act?" .. table.concat(parts, "&")
    -- The reply holds the next screen, superseding any pending plain refresh.
    if self.pending_fetch then
        UIManager:unschedule(self.pending_fetch)
        self.pending_fetch = nil
    end
    self.acting = true
    self:whenOnline(function()
        self.acting = nil
        self:_performFetch(path)
        -- Drop taps made while the request blocked the screen. They were aimed at
        -- the old picture and could untick the task that was just ticked.
        if Input and Input.inhibitInputUntil then Input:inhibitInputUntil(0.3) end
    end)
end

function TrmnlDisplay:downloadImageIfNeeded(response)
    local filename = response.filename or self.CONSTANTS.FILES.DEFAULT_IMAGE
    if not filename:match("%.png$") then
        filename = filename .. ".png"
    end
    if not filename:match("^[%w_-]+%.png$") then return nil, "Invalid image name" end

    local screens_folder = DataStorage:getDataDir() .. "/" .. self.CONSTANTS.FILES.SCREENS_FOLDER
    lfs.mkdir(screens_folder)
    local image_path = screens_folder .. "/" .. filename

    -- Check if image has changed
    if filename == self.last_image_filename and lfs.attributes(image_path, "mode") == "file" then
        logger.info("TRMNL: Image unchanged, using cached file:", image_path)
        return image_path
    end

    logger.info("TRMNL: Image changed, downloading:", filename)

    local downloaded, reason = self:downloadImage(response.image_url, image_path)
    if not downloaded then
        return nil, reason
    end

    for name in lfs.dir(screens_folder) do
        if name ~= filename and name:match("^[%w_-]+%-%x+%.png$") then
            os.remove(screens_folder .. "/" .. name)
        end
    end
    self.last_image_filename = filename
    return image_path
end

--[[--
Finalize successful fetch - cleanup, reset state, and schedule next refresh.
]]
function TrmnlDisplay:finalizeFetchSuccess(image_path, zones, data, rotation)
    -- Server image names include a hash of the pixels. A cached poll should
    -- neither repaint the screen nor put a transient message over it.
    if not self.image_widget or self.displayed_path ~= image_path
            or self.image_widget.dimen.w ~= Screen:getWidth()
            or self.image_widget.dimen.h ~= Screen:getHeight() then
        if not self:displayImage(image_path, data, rotation) then
            self.last_image_filename = nil
            self:handleFetchError("Failed to render dashboard")
            return
        end
        self.displayed_path = image_path
    else
        self:release()
    end
    -- Keep taps and holds aligned with the last successfully displayed image.
    self.zones = zones
    logger.info("TRMNL: Fetch and display completed successfully")

    -- Kindle dash: Wi-Fi off after the fetch when asked (saves battery), else KOReader's normal rule
    if self.wifi_off_task then
        UIManager:unschedule(self.wifi_off_task)
        self.wifi_off_task = nil
    end
    if self.dash_static or self.dash_wifi_off then
        self.wifi_off_task = function()
            self.wifi_off_task = nil
            NetworkMgr:turnOffWifi()
        end
        UIManager:scheduleIn(1, self.wifi_off_task)
    end  -- "Keep on": leave the radio up so taps respond instantly

    self.retry_manager:reset()

    if self.dash_static then
        self:unscheduleRefreshTask()  -- static image: stays until you tap
    else
        self:scheduleNextRefresh()
    end
end

--[[--
Main workflow - fetches screen from API and displays it.

Called by user action, auto-refresh timer, or network availability callback.
Uses pipeline pattern for clear flow control and early exits on errors.
]]
function TrmnlDisplay:fetchAndDisplay()
    if self.pending_fetch then return end
    -- Keep a newspaper or flashcard open over Books until the reader closes it.
    if self.image_widget and UIManager.getTopmostVisibleWidget
            and UIManager:getTopmostVisibleWidget() ~= self.image_widget then
        return self:scheduleNextRefresh()
    end
    logger.info("TRMNL: Starting fetch and display cycle")

    -- NOTE: a failed Wi-Fi connection never runs the callback, so the retry is booked before trying.
    -- A successful fetch replaces it with the normal refresh.
    if self.auto_refresh_enabled then
        self:unscheduleRefreshTask()
        local retry_delay = self.retry_manager:increment()
        logger.info("TRMNL: Retry booked in", retry_delay, "seconds in case this attempt fails")
        UIManager:scheduleIn(retry_delay, self.refresh_task)
    end

    -- Coalesce bursts of taps, including during Wi-Fi reconnection.
    local function fetch()
        if self.pending_fetch ~= fetch then return end
        self.pending_fetch = nil
        self:_performFetch()
    end
    self.pending_fetch = fetch
    self:whenOnline(function(reconnected)
        if self.pending_fetch == fetch then
            UIManager:scheduleIn(reconnected and 2 or (self.lyrics_interval and 0.02 or 0.35), fetch)
        end
    end)
end

--[[--
Perform the actual fetch and display after WiFi is ready.
]]
function TrmnlDisplay:_performFetch(action)
    local response, reason = self:fetchScreenMetadata(action)
    -- An older server only confirms the tap, so ask for the screen separately.
    if action and response and response.ok ~= nil and not response.image_url then
        response, reason = self:fetchScreenMetadata()
    end
    if not response or not response.image_url then
        -- NOTE: the API reports device/token problems as HTTP 200 with
        -- {"status": 500, "error": "..."}, so the only place that detail survives is here.
        local detail = response and (response.error or
            (response.status and "status " .. tostring(response.status)))
        if detail then
            logger.err("TRMNL: API returned no image_url:", detail)
        end
        self:handleFetchError(reason or detail or "Failed to fetch screen metadata", action)
        NetworkMgr:afterWifiAction()
        return
    end

    self:updateRefreshInterval(response)
    self.dash_static = response.static == true      -- Kindle dash: keep this image, no auto refresh
    self.dash_wifi_off = response.wifi_off == true  -- Kindle dash: radio off between fetches
    self:setNight(response.quiet == true and tonumber(response.refresh_rate) or nil)
    if response.frontlight ~= nil and response.frontlight_seq ~= self.light_seq then
        self.light_seq = response.frontlight_seq
        self:applyFrontlight(tonumber(response.frontlight))
    end

    -- The newer server puts the picture in the reply, or leaves it out when it is
    -- already on screen. Either way there is nothing more to download.
    if response.rotation then
        local data = type(response.image) == "string" and require("mime").unb64(response.image) or nil
        if data or (self.image_widget and response.filename == self.displayed_path) then
            return self:finalizeFetchSuccess(response.filename, response.zones, data, response.rotation)
        end
    end

    local image_path, reason = self:downloadImageIfNeeded(response)
    if not image_path then
        self:handleFetchError(reason and "Failed to download image: " .. reason or "Failed to download image", action)
        NetworkMgr:afterWifiAction()
        return
    end

    self:finalizeFetchSuccess(image_path, response.zones, nil, response.rotation)
end

--============================================================================--
-- Auto-Refresh Control
--
-- These methods start/stop the automatic refresh cycle.
-- Called by menu actions and lifecycle hooks.
--============================================================================--

--[[--
Start auto-refresh cycle.

Called by:
- User selecting "Start dashboard" menu item
- Plugin init() if auto-refresh was previously enabled

Flow:
1. Enable auto-refresh flag
2. Save state to disk
3. Fetch and display immediately (no delay for first refresh)
4. fetchAndDisplay() will schedule subsequent refreshes
]]
function TrmnlDisplay:startAutoRefresh()
    logger.info("TRMNL: Starting auto-refresh")
    self.settings.dashboard_enabled = true

    -- NOTE: Ensure clean state before starting
    self:cancelPendingWork()

    self.auto_refresh_enabled = true
    self:saveSettings()                 -- Persist across KOReader restarts
    self:setAwake(true)                 -- Kindle dash: never auto-sleep while the dashboard runs

    self:showProgress("Opening dashboard…")

    -- Start immediately - will display the image and schedule next refresh
    self:fetchAndDisplay()

    logger.dbg("TRMNL: Auto-refresh started, initial fetch triggered")
end

--[[--
Stop auto-refresh cycle.

Called by:
- User selecting "Stop dashboard" menu item
- Closing the dashboard (onGestureClose)
- Device lifecycle events (suspend, plugin close)

Unschedules any pending refresh tasks using UIManager:unschedule().
]]
function TrmnlDisplay:stopAutoRefresh()
    self:cancelPendingWork()
    if not self.auto_refresh_enabled then return end

    self.auto_refresh_enabled = false
    self:setNight(nil)
    self:saveSettings() -- Persist across KOReader restarts
    self:setAwake(false)

    logger.dbg("TRMNL: Auto-refresh stopped, all tasks unscheduled")
end

--============================================================================--
-- Lifecycle Handlers
--
-- These are lifecycle hooks called automatically by KOReader:
-- - onSuspend: Called when device is about to sleep
-- - onResume: Called when device wakes from sleep
-- - onCloseWidget: Called when plugin is disabled or KOReader exits
--
-- Proper lifecycle handling ensures:
-- - Tasks don't run while device is suspended (saves battery)
-- - Fresh data is fetched immediately on wake
-- - No resource leaks when plugin is disabled
--============================================================================--

--[[--
Device is suspending (going to sleep).

Unschedule refresh task to prevent it running during sleep.
]]
function TrmnlDisplay:onSuspend()
    self:cancelPendingWork()
    self.displayed_path = nil
    if self.auto_refresh_enabled then self:setAlarm() end
end

--[[--
Device is resuming (waking from sleep).

If auto-refresh is enabled, fetch immediately rather than waiting for the
scheduled interval. This ensures fresh data after potentially long sleep periods.
Unschedules any pending task first to prevent double-refresh.

NOTE: If auto_restore_wifi is enabled, skip immediate fetch to prevent duplicate
network events and connection UI popups. The WiFi will be auto-restored and we'll
wait for the next scheduled refresh instead.
]]
function TrmnlDisplay:onResume()
    self:cancelAlarm()
    if self.auto_refresh_enabled and self.sleep_until then
        local left = self.sleep_until - os.time()
        if left > 0 then
            -- Woken by hand at night: taps work, and it may fall asleep again.
            logger.info("TRMNL: still quiet hours, next refresh in", left, "seconds")
            UIManager:scheduleIn(left, self.refresh_task)
        else
            -- Morning. Give KOReader time to bring Wi-Fi back before the refresh.
            self:setNight(nil)
            UIManager:scheduleIn(20, self.refresh_task)
        end
        return
    end
    if self.auto_refresh_enabled then self:setAwake(true) end
    if Device:hasWifiRestore() and NetworkMgr.wifi_was_on and
        G_reader_settings:isTrue("auto_restore_wifi") then
        if self.auto_refresh_enabled then
            self:scheduleNextRefresh()
        end
        return
    end

    if not self.auto_refresh_enabled then
        return
    end

    self:unscheduleRefreshTask()
    self:fetchAndDisplay()
end

--[[--
Plugin is being disabled or KOReader is exiting.

Clean up:
- Stop auto-refresh cycle
- Close any displayed image widgets
- Settings are automatically flushed by onFlushSettings()
]]
function TrmnlDisplay:onCloseWidget()
    logger.dbg("TRMNL: Plugin closing")
    self:stopAutoRefresh()
    self:closeImage()
end

--============================================================================--
-- UI Configuration
--
-- These methods create and manage user interface elements:
-- - Configuration dialogs for settings
-- - Main menu integration
-- - Submenus for advanced options
--
-- KOReader UI Components Used:
-- - MultiInputDialog: Multiple text/number fields in one dialog
-- - InfoMessage: Temporary notification pop-ups
-- - menu_items table: Hierarchical menu structure
-- - text_func: Dynamic menu text based on state
-- - checked_func: Radio button/checkbox state
--============================================================================--

--[[--
Show configuration dialog for basic settings.

Uses MultiInputDialog which provides multiple input fields in one dialog:
- API Key (password-masked text input)
- Base URL (text input)

Fields are retrieved via getFields() which returns array of values in order.
]]
function TrmnlDisplay:showConfigDialog()
    -- Get auto-detected MAC to show as placeholder/hint
    local auto_mac = self:getMacAddress() or "Auto-detect unavailable"
    local mac_hint = auto_mac ~= "Auto-detect unavailable"
        and _("MAC address (leave empty to use:") .. auto_mac .. ")"
        or _("MAC address (auto-detect unavailable)")

    self.config_dialog = MultiInputDialog:new {
        title = _("Configure TRMNL"),
        fields = {
            {
                text = self.settings.api_key or "",
                hint = _("Enter your TRMNL API key"),
                input_type = "string",
                password = true,
            },
            {
                text = self.settings.base_url or "https://trmnl.app",
                hint = _("TRMNL base URL"),
                input_type = "string",
            },
            {
                text = self.settings.mac_header_name or "ID",
                hint = _("MAC address header name (e.g. ID)"),
                input_type = "string",
            },
            {
                text = self.settings.mac_address or "",
                hint = mac_hint,
                input_type = "string",
            },
        },
        buttons = {
            {
                {
                    text = _("Cancel"),
                    id = "close",
                    callback = function()
                        UIManager:close(self.config_dialog)
                    end,
                },
                {
                    text = _("Save"),
                    is_enter_default = true,
                    callback = function()
                        local fields = self.config_dialog:getFields()
                        self.settings.api_key = fields[1]
                        self.settings.base_url = fields[2]
                        self.settings.mac_header_name = fields[3]
                        self.settings.mac_address = fields[4] ~= "" and fields[4] or nil
                        self:saveSettings()
                        UIManager:close(self.config_dialog)
                        self:showInfo("TRMNL settings saved.")
                    end,
                },
            },
        },
    }

    UIManager:show(self.config_dialog)
end

--============================================================================--
-- Menu Builders
--============================================================================--

--[[--
Create a toggle menu item that switches between two states.
@tparam string label_when_on Text to show when currently on
@tparam string label_when_off Text to show when currently off
@tparam function getter Function that returns current state (boolean)
@tparam function toggler Function called to toggle state, should return success message
@treturn table Menu item configuration
]]
function TrmnlDisplay:createToggleMenuItem(label_when_on, label_when_off, getter, toggler)
    return {
        text_func = function()
            return getter() and _(label_when_on) or _(label_when_off)
        end,
        callback = function()
            local message = toggler()
            if message then
                UIManager:show(InfoMessage:new {
                    text = _(message),
                    timeout = 2,
                })
            end
        end
    }
end

--[[--
Create a radio button menu item for exclusive choices.
@tparam string label Display text
@tparam string setting_key Settings key to check/update
@tparam string value Value to compare and set
@treturn table Menu item configuration
]]
function TrmnlDisplay:createRadioMenuItem(label, setting_key, value)
    return {
        text = _(label),
        checked_func = function()
            return self.settings[setting_key] == value
        end,
        callback = function()
            self.settings[setting_key] = value
            self:saveSettings()
        end
    }
end

--[[--
Create menu item constructors for each feature.
]]
function TrmnlDisplay:createFetchMenuItem()
    return {
        text = _("Fetch screen now"),
        callback = function()
            -- Opening the dashboard from this item must also turn it on.
            -- A bare fetch shows it without auto-refresh or start after a restart.
            self:onTrmnlStartInteractive()
        end
    }
end

function TrmnlDisplay:createConfigMenuItem()
    return {
        text = _("Configure TRMNL"),
        keep_menu_open = true,
        callback = function()
            self:showConfigDialog()
        end
    }
end

function TrmnlDisplay:createAutoRefreshToggle()
    return self:createToggleMenuItem(
        "Stop dashboard",
        "Start dashboard",
        function() return self.auto_refresh_enabled end,
        function()
            if self.auto_refresh_enabled then
                self.settings.dashboard_enabled = false
                self:stopAutoRefresh()
                return "Dashboard stopped."
            else
                self:startAutoRefresh()
                return "Dashboard started."
            end
        end
    )
end

function TrmnlDisplay:createNotificationsToggle()
    return self:createToggleMenuItem(
        "Hide status notifications",
        "Show status notifications",
        function() return self.settings.show_notifications end,
        function()
            self.settings.show_notifications = not self.settings.show_notifications
            self:saveSettings()
            return self.settings.show_notifications
                and "Status notifications enabled (errors always shown)"
                or "Status notifications hidden (errors still shown)"
        end
    )
end

--============================================================================--
-- Menu Integration
--============================================================================--

--[[--
Register plugin in KOReader's main menu.
]]
function TrmnlDisplay:addToMainMenu(menu_items)
    menu_items.trmnl = {
        text = _("TRMNL Display"),
        sorting_hint = "tools",
        sub_item_table = {
            self:createFetchMenuItem(),
            self:createConfigMenuItem(),
            self:createAutoRefreshToggle(),
            self:createNotificationsToggle(),
            {
                text = _("Dashboard gestures"),
                sub_item_table = {
                    self:createRadioMenuItem("Tap closes the screen", "close_gesture", nil),
                    self:createRadioMenuItem("Hold closes, tap fetches a new screen", "close_gesture", "hold"),
                }
            },
            {
                text = _("E-ink refresh type"),
                sub_item_table = {
                    self:createRadioMenuItem("UI (balanced)", "refresh_type", "ui"),
                    self:createRadioMenuItem("Full (best quality)", "refresh_type", "full"),
                    self:createRadioMenuItem("Flash UI (with flash)", "refresh_type", "flashui"),
                    self:createRadioMenuItem("Partial (fastest)", "refresh_type", "partial"),
                }
            },
        }
    }
end

function TrmnlDisplay:onTrmnlFetch()
    self:fetchAndDisplay()
end

function TrmnlDisplay:onTrmnlStartInteractive()
    if self.auto_refresh_enabled then
        self:fetchAndDisplay()
    else
        self:startAutoRefresh()
    end
end

return TrmnlDisplay
