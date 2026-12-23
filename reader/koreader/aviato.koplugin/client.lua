--[[
Minimal JSON-over-HTTP client for the Aviato server.
Only the server URL and a device token (from PIN pairing) are stored.
]]
local http = require("socket.http")
local json = require("json")
local ltn12 = require("ltn12")
local socket = require("socket")
local socketutil = require("socketutil")
local logger = require("logger")

local Client = {}

-- Returns status code (number or nil), decoded body (table or nil), error text.
function Client.request(base_url, token, method, path, body)
    if not base_url or base_url == "" then
        return nil, nil, "Set the Aviato server address first."
    end
    local url = base_url:gsub("/+$", "") .. path
    local payload = body and json.encode(body) or nil
    local sink = {}
    local headers = { ["Accept"] = "application/json" }
    if token and token ~= "" then headers["Authorization"] = "Bearer " .. token end
    if payload then
        headers["Content-Type"] = "application/json"
        headers["Content-Length"] = tostring(#payload)
    end
    -- AI answers on a CPU-only server can take a while; the server itself
    -- answers 202 after ~25 s. The first number is the longest silence allowed,
    -- so it must be longer than that.
    socketutil:set_timeout(35, 40)
    local code, _, status = socket.skip(1, http.request{
        url = url,
        method = method,
        headers = headers,
        source = payload and ltn12.source.string(payload) or nil,
        sink = socketutil.table_sink(sink),
    })
    socketutil:reset_timeout()
    local text = table.concat(sink)
    if type(code) ~= "number" then
        logger.warn("Aviato: request failed", path, code, status)
        return nil, nil, "Cannot reach Aviato. Check Wi-Fi and the server address."
    end
    local ok, decoded = pcall(json.decode, text)
    if not ok or type(decoded) ~= "table" then decoded = nil end
    if code >= 400 then
        return code, decoded, (decoded and decoded.error) or ("Server error " .. code)
    end
    return code, decoded, nil
end

return Client
