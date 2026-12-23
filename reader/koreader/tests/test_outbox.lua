-- Run inside KOReader's LuaJIT with setupkoenv, the plugin folder on package.path
-- and a fresh temp folder as arg[1] (the real ffi/util child process is used).
-- Ported from kindle-trmnl/tests/test_aviato_queue.lua for the new request format.
local dir = assert(arg[1])
local next_call
local socket = require("socket")
package.loaded["datastorage"] = {getSettingsDir = function() return dir end}
package.loaded["ui/uimanager"] = {scheduleIn = function(_, _, cb) next_call = cb end}
local online, success, configured = false, false, true
package.loaded["ui/network/manager"] = {isConnected = function() return online end}
package.loaded["link"] = {
    mode = function() return configured and "dashboard" or nil end,
    request = function(method, path, body)
        assert(method == "POST" and path == "/api/koreader/capture" and #body.items == 1)
        local item = body.items[1]
        -- Exactly the fields the server's schema accepts, with a highlight upgrade.
        assert(item.text == "The parcel arrived." and item.highlighted == true and item.book == "a" and item.page == 2)
        assert(item.title == "" and item.chapter == "")
        return success and {code = 200, data = {ok = true}} or {err = "offline"}
    end,
}
local function run()
    local cb = next_call
    next_call = nil
    cb()
end
local q = require("outbox")
assert(q.count() == 0)
assert(not q.add({book = "", page = 2}, "No book id.", false))
assert(q.add({book = "a", page = 2}, "The parcel arrived.", false))
assert(q.add({book = "a", page = 2}, "The parcel arrived.", true))
assert(q.count() == 1)
-- Offline: the scheduled send does nothing and leaves the item queued.
run()
assert(q.count() == 1 and not next_call)
-- The queue survives a restart (new module load reads the JSON file).
package.loaded["outbox"] = nil
q = require("outbox")
assert(q.count() == 1)
-- Not set up: still nothing sent.
online, configured = true, false
q.schedule()
run()
assert(q.count() == 1 and not next_call)
configured = true
-- Online but the server fails: retried later, item kept.
q.schedule()
run()
socket.sleep(0.4)
run()
assert(q.count() == 1 and next_call)
-- Server accepts: item acknowledged and removed, file deleted.
success = true
for _ = 1, 10 do
    run()
    if not next_call then break end
    socket.sleep(0.3)
end
assert(q.count() == 0 and not next_call)
assert(not io.open(dir .. "/aviato-outbox.json", "r"))
print("PASS: offline capture, highlight upgrade, reload, setup check, child upload retry, acknowledgement")
