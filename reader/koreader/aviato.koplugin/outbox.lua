-- A small, durable outbox of page excerpts and highlights for flashcards.
-- Ported from the dropped kindle-trmnl aviatoreader.koplugin queue; it now posts
-- to Aviato Reader's POST /api/koreader/capture, and Aviato's nightly job turns
-- them into cards in the same deck the browser uses.
-- Only the parent process changes the queue. A failed or interrupted upload is
-- safe to repeat: the server keys each excerpt by book + text.
local DataStorage = require("datastorage")
local NetworkMgr = require("ui/network/manager")
local UIManager = require("ui/uimanager")
local ffiutil = require("ffi/util")
local json = require("json")
local Link = require("link")
local M = {}
local path = DataStorage:getSettingsDir() .. "/aviato-outbox.json"
local items = {}
local f = io.open(path, "r")
if f then
    local ok, saved = pcall(json.decode, f:read("*a"))
    f:close()
    if ok and type(saved) == "table" then
        for _, item in ipairs(saved) do
            if type(item) == "table" and type(item.text) == "string" and item.page and item.book then
                items[#items + 1] = item
            end
        end
    end
end

local function save()
    if #items == 0 then os.remove(path); return true end
    -- Write then rename, so a crash or flat battery never leaves half a file.
    local tmp = path .. ".tmp"
    local out = io.open(tmp, "w")
    if not out then return false end
    local wrote = out:write(json.encode(items))
    local closed = out:close()
    return wrote and closed and os.rename(tmp, path)
end

local busy, pending
function M.schedule(delay)
    if busy or #items == 0 or pending then return end
    pending = function()
        pending = nil
        if busy or #items == 0 then return end
        -- Not connected or not set up: keep everything for the next schedule().
        if not NetworkMgr:isConnected() or not Link.mode() then return end
        -- The server takes at most 8 excerpts per request.
        local batch, sending = {}, {}
        for i = 1, math.min(#items, 8) do
            local it = items[i]
            batch[i] = { book = it.book, title = it.title or "", chapter = it.chapter or "",
                         page = it.page, text = it.text, highlighted = it.highlighted and true or false }
            sending[it] = true
        end
        local pid, fd = ffiutil.runInSubProcess(function(_, child_fd)
            local r = Link.request("POST", "/api/koreader/capture", { items = batch })
            local ok = r and r.code == 200 and r.data and r.data.ok
            ffiutil.writeToFD(child_fd, ok and "ok" or "-", true)
        end, true)
        if not pid then return end
        busy = true
        local function collect()
            if not ffiutil.isSubProcessDone(pid) then
                UIManager:scheduleIn(1, collect)
                return
            end
            busy = nil
            local ok = ffiutil.readAllFromFD(fd) == "ok"
            if ok then
                for i = #items, 1, -1 do
                    if sending[items[i]] then table.remove(items, i) end
                end
                save()
            end
            -- Drain the rest quickly after a success; back off for 5 min after a failure.
            M.schedule(ok and 2 or 300)
        end
        UIManager:scheduleIn(1, collect)
    end
    UIManager:scheduleIn(delay or 2, pending)
end

-- info comes from passages.describe(): { book, title, chapter, page }.
function M.add(info, text, highlighted)
    if not info or not info.page or info.page < 1 or info.book == "" or not text or not text:find("%S") then
        return false
    end
    for i, item in ipairs(items) do
        if item.book == info.book and item.text == text then
            -- Already queued. A new highlight upgrades a plain page excerpt.
            if not highlighted or item.highlighted then M.schedule(); return true end
            table.remove(items, i)
            break
        end
    end
    info.text, info.highlighted = text, highlighted
    items[#items + 1] = info
    -- Cap the queue while offline; drop plain pages before highlights.
    if #items > 40 then
        local discard = 1
        for i, item in ipairs(items) do
            if not item.highlighted then discard = i; break end
        end
        table.remove(items, discard)
    end
    local saved = save()
    M.schedule()
    return saved
end

function M.count() return #items end
return M
