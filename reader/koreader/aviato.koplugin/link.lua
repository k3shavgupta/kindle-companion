--[[
How this Kindle reaches Aviato Reader.

Preferred: the TRMNL dashboard's private bridge (POST /kindle/reader). The
dashboard server keeps the Aviato Reader device token and forwards only a fixed
list of API calls, and only for the paired Kindle. So no second secret lives on
the device and the reader never has to pair this plugin separately.

Fallback: a direct connection to Aviato Reader, if this plugin was paired with a
PIN (Tools > Aviato Reader > Pair with PIN). Same API, same answers.

Call request() only from a child process (Trapper or runInSubProcess). A slow
AI answer must never freeze KOReader's UI, and a cancelled tap just kills it.
]]
local DataStorage = require("datastorage")
local LuaSettings = require("luasettings")
local json = require("json")
local Client = require("client")

local Link = {}

-- The dashboard plugin stores its address and key in settings/trmnl.lua
-- (copied there from server.txt and apikey.txt when it starts).
local function dashboard()
    local ok, s = pcall(function()
        return LuaSettings:open(DataStorage:getSettingsDir() .. "/trmnl.lua"):readSetting("settings")
    end)
    if not ok or type(s) ~= "table" then return end
    local url, key = s.base_url, s.api_key
    -- An unconfigured install still carries the template placeholder.
    if type(url) ~= "string" or not url:match("^https?://") or url:find("SERVER_URL_HERE", 1, true) then return end
    if type(key) ~= "string" or not key:find("%S") then return end
    return (url:gsub("/+$", "")), key
end

local function direct()
    local s = G_reader_settings:readSetting("aviato_reader") or {}
    if type(s.url) == "string" and s.url ~= "" and type(s.token) == "string" and s.token ~= "" then
        return s.url, s.token
    end
end

-- "dashboard", "direct" or nil. Cheap enough to call before every request.
function Link.mode()
    if dashboard() then return "dashboard" end
    if direct() then return "direct" end
end

local function decode(text)
    local ok, data = pcall(json.decode, text or "")
    if ok and type(data) == "table" then return data end
end

local function viaDashboard(url, key, method, path, body)
    local http = require("socket.http")
    local ltn12 = require("ltn12")
    local socketutil = require("socketutil")
    -- The bridge picks GET or POST from its own allowlist; we only name the path.
    local payload = json.encode(method == "GET" and { path = path } or { path = path, body = body or {} })
    local sink = {}
    -- Child process only. This private channel must never go through a web proxy.
    http.PROXY = nil
    -- First number: longest silence allowed. Second: whole request.
    -- Nothing arrives while the AI is thinking, and Aviato answers 202 for slow AI
    -- after about 25 s, so the silence limit must be longer than that. It was 10 s,
    -- which dropped every answer that took longer than 10 s.
    socketutil:set_timeout(35, 45)
    local ok, code = http.request{
        url = url .. "/kindle/reader", method = "POST", redirect = false,
        headers = {
            ["access-token"] = key,
            ["Content-Type"] = "application/json",
            ["Content-Length"] = tostring(#payload),
        },
        source = ltn12.source.string(payload),
        sink = socketutil.table_sink(sink),
    }
    socketutil:reset_timeout()
    if ok ~= 1 or type(code) ~= "number" then
        if code == "timeout" or code == "wantread" or code == "sink timeout" then
            return { err = "Aviato is taking too long to answer. Try again." }
        end
        return { err = "Could not reach Aviato. Check Wi-Fi and try again." }
    end
    local data = decode(table.concat(sink))
    if code == 403 then
        return { code = code, err = "Aviato could not verify this Kindle. Check the dashboard connection." }
    end
    if code >= 400 then
        return { code = code, data = data, err = (data and data.error) or ("Aviato error " .. code) }
    end
    return { code = code, data = data or {} }
end

-- Returns { code = number, data = table } or { err = "message" }.
function Link.request(method, path, body)
    local url, key = dashboard()
    if url then return viaDashboard(url, key, method, path, body) end
    local base, token = direct()
    if not base then
        return { err = "Aviato Reader is not set up. Use the TRMNL dashboard, or pair this plugin under Tools > Aviato Reader." }
    end
    local code, data, err = Client.request(base, token, method, path, body)
    if err then return { code = code, data = data, err = err } end
    return { code = code, data = data or {} }
end

return Link
