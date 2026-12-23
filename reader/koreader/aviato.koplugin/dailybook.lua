--[[
The Aviato Daily as a book on this Kindle.

Aviato builds the paper overnight as a small EPUB (about 20 KB). It is downloaded
the first time it is opened, then read from here, so later taps need no Wi-Fi.
Only the newest date is kept: opening a new paper removes the older ones, with
their reading positions. Papers live in KOReader's own folder, not in documents,
so they never mix with books.
]]
local DataStorage = require("datastorage")
local DocSettings = require("docsettings")
local lfs = require("libs/libkoreader-lfs")
local realpath = require("ffi/util").realpath

-- The full path, because KOReader's history stores full paths and the plugin must
-- find a paper there again. On a Kindle getDataDir() is just ".".
local M = { dir = (realpath(DataStorage:getDataDir()) or DataStorage:getDataDir()) .. "/aviato-daily" }

-- Look of the first paper: the same as the books from the Aviato library.
-- After that, each paper copies whatever the reader changed in the one before.
local LOOK = {
    font_face = "Bookerly",
    copt_font_size = 28,
    copt_line_spacing = 120,
    copt_t_page_margin = 26,
    copt_b_page_margin = 24,
    copt_h_page_margins = { 32, 32 },
    hyphenation = false,
    style_tweaks = { font_family_all_inherit = true, lineheight_all_inherit = true },
}

local function isFile(path) return lfs.attributes(path, "mode") == "file" end

-- "2026-12-23", "15" -> the full path. Both parts are checked, because the date
-- comes from the network and must never lead outside the folder.
local function pathFor(date, mode)
    if type(date) ~= "string" or not date:match("^%d%d%d%d%-%d%d%-%d%d$") then return end
    if mode ~= "5" and mode ~= "15" and mode ~= "deep" then return end
    return M.dir .. "/Aviato Daily " .. date .. " " .. mode .. ".epub"
end

-- Every paper on the device as { path = , date = }, newest first.
local function saved()
    local list = {}
    if lfs.attributes(M.dir, "mode") ~= "directory" then return list end
    for name in lfs.dir(M.dir) do
        local date = name:match("^Aviato Daily (%d%d%d%d%-%d%d%-%d%d) %w+%.epub$")
        if date then list[#list + 1] = { path = M.dir .. "/" .. name, date = date } end
    end
    table.sort(list, function(a, b) return a.date > b.date end)
    return list
end

-- Today's paper if it is already here, so it can open without asking Aviato.
function M.today(mode)
    local path = pathFor(os.date("%Y-%m-%d"), mode)
    if path and isFile(path) then return path end
end

function M.isDaily(path)
    return type(path) == "string" and path:sub(1, #M.dir + 1) == M.dir .. "/"
end

-- Give a new paper the text size, margins and font of the previous one.
local function copyLook(path)
    local before = saved()[1]
    local old = before and DocSettings:open(before.path)
    local new = DocSettings:open(path)
    for key, default in pairs(LOOK) do
        local value = old and old:readSetting(key)
        if value == nil then value = default end
        new:saveSetting(key, value)
    end
    new:flush()
end

-- Store the answer of /api/daily/book. Returns the path, or nil and a message.
function M.save(data)
    local path = pathFor(data.date, data.mode)
    if not path or type(data.epub) ~= "string" then return nil, "Aviato sent an unreadable paper. Try again." end
    if isFile(path) then return path end -- keep the reading position
    local ok, epub = pcall(require("ffi/sha2").base64_to_bin, data.epub)
    -- "PK" starts every EPUB. The size catches a reply that was cut short.
    if not ok or type(epub) ~= "string" or epub:sub(1, 2) ~= "PK" or #epub ~= data.size then
        return nil, "The paper did not arrive complete. Try again."
    end
    if lfs.attributes(M.dir, "mode") ~= "directory" then lfs.mkdir(M.dir) end
    copyLook(path)
    -- Write beside it, then rename, so a half-written paper is never opened.
    local tmp = M.dir .. "/download.part"
    local file = io.open(tmp, "wb")
    local written = file and file:write(epub)
    if file then file:close() end
    if not written or not os.rename(tmp, path) then
        os.remove(tmp)
        return nil, "Could not save the paper. Check the free space on this Kindle."
    end
    return path
end

-- Called once a paper is open: remove papers from other dates.
function M.clean(open_path)
    local date = open_path:match("Aviato Daily (%d%d%d%d%-%d%d%-%d%d) %w+%.epub$")
    if not date then return end
    for _, paper in ipairs(saved()) do
        if paper.date ~= date then
            os.remove(paper.path)
            DocSettings:open(paper.path):purge()
        end
    end
end

return M
