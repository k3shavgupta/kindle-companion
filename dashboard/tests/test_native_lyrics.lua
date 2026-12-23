local L = dofile(arg[1])
local t = L.parse{syncedLyrics="[00:03.10]Hello\n[00:00.25][00:05.50]है\n[00:06.99]"}
assert(#t.cues==3 and t.cues[1].at==.25 and t.cues[3].at==5.5)
assert(t.cues[2].pos==4 and t.cues[3].pos==10)
assert(L.parse{plainLyrics="test"}.text=="test")
assert(not L.parse{syncedLyrics="[ar:foo]"})
local rows = {{offset=1},{offset=4},{offset=8},{offset=10}}
local first, last = L.cueRows(rows, t.cues[2])
assert(first == 2 and last == 3, "both parts of the wrapped line must stay black")
first, last = L.cueRows(rows, t.cues[3])
assert(first == 4 and last == 4, "last line should have its own highlight")
if arg[2] then
    local clock = require("socket").gettime
    local start = clock()
    local tracks = assert(L.search("twinkle twinkle little star"))
    local found = clock()
    assert(#tracks>0)
    for _,track in ipairs(tracks) do
        if track.hasSyncedLyrics then
            local song = assert(L.load(track))
            assert(#song.cues > 0)
            print("timed lines",#song.cues,"search seconds",found-start,"load seconds",clock()-found)
            break
        end
    end
end
print("native lyrics OK")
