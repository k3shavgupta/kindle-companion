-- From aviato-reader, in KOReader's folder on the Kindle or any LuaJIT with lfs:
--   luajit koreader/tests/test_dailybook.lua <empty folder>
-- Real files in a temporary folder; only the reading settings are faked.
local dir = assert(arg[1], "give an empty folder")
local lfs = require("libs/libkoreader-lfs")
local settings, purged = {}, {}
package.loaded["datastorage"] = { getDataDir = function() return dir end }
package.loaded["docsettings"] = { open = function(_, path)
    local data = settings[path] or {}
    return {
        readSetting = function(_, k) return data[k] end,
        saveSetting = function(_, k, v) data[k] = v end,
        flush = function() settings[path] = data end,
        purge = function() settings[path] = nil; purged[#purged + 1] = path end,
    }
end }
local sha2 = require("ffi/sha2")
local Daily = dofile("koreader/aviato.koplugin/dailybook.lua")

local function paper(date, mode, body)
    local bytes = "PK\3\4" .. (body or "news \0\255 of the day")
    return { date = date, mode = mode, size = #bytes, epub = sha2.bin_to_base64(bytes) }, bytes
end
local function read(path)
    local f = assert(io.open(path, "rb"))
    local s = f:read("*a")
    f:close()
    return s
end

local today = os.date("%Y-%m-%d")
assert(not Daily.today("15"))
local data, bytes = paper("2026-12-22", "15")
local first = assert(Daily.save(data))
assert(read(first) == bytes and Daily.isDaily(first) and not Daily.isDaily("/books/a.epub") and not Daily.isDaily(nil))
assert(settings[first].font_face == "Bookerly" and settings[first].copt_font_size == 28 and settings[first].hyphenation == false)
assert(not Daily.today("15")) -- yesterday's paper is not today's

-- The next paper keeps the text size the reader chose. Saving twice keeps the first file.
settings[first].copt_font_size, settings[first].last_xpointer = 34, "somewhere"
local second = assert(Daily.save((paper(today, "15"))))
assert(settings[second].copt_font_size == 34 and settings[second].last_xpointer == nil)
assert(Daily.today("15") == second and not Daily.today("5"))
settings[second].last_xpointer = "page 4"
assert(Daily.save((paper(today, "15", "different"))) == second and read(second) == bytes and settings[second].last_xpointer == "page 4")

-- Opening a paper removes other dates, and keeps today's other lengths.
local deep = assert(Daily.save((paper(today, "deep"))))
Daily.clean(deep)
assert(lfs.attributes(first) == nil and purged[1] == first and #purged == 1)
assert(lfs.attributes(second) and lfs.attributes(deep))
Daily.clean("/books/a.epub")
assert(lfs.attributes(second))

-- Bad answers never become files.
local function refused(change)
    local bad = paper("2026-12-25", "5")
    for k, v in pairs(change) do bad[k] = v end
    local path, err = Daily.save(bad)
    assert(path == nil and type(err) == "string")
end
refused{ date = "../../evil" }
refused{ date = 7 }
refused{ mode = "../5" }
refused{ size = 3 }
refused{ epub = false }
refused{ epub = sha2.bin_to_base64("<html>sign in</html>") }
local count = 0
for name in lfs.dir(Daily.dir) do if name:sub(1, 1) ~= "." then count = count + 1 end end
assert(count == 2, "left a file behind")
print("PASS: save, reopen, text settings carried over, old papers removed, bad answers refused")
