-- Independent text reader. No playback data or keys leave
-- the dashboard. Only the typed search and the chosen LRCLIB id go to LRCLIB.
local util = require("util")
local json = require("json")
local clock = require("socket").gettime
local L = {}
-- Large enough to read from across a desk on the 600 × 800
-- Kindle. KOReader scales the size for other screens.
local DEFAULT_SIZE = 44

local function get(path)
    local cmd = util.shell_escape({"/usr/bin/curl", "-q", "-fsS", "--compressed",
        "--connect-timeout", "3", "--max-time", "5", "--retry", "1", "--retry-max-time", "6", "--max-filesize", "524288",
        "-A", "KindleLyrics/1.0 (KOReader)", "https://lrclib.net/api/" .. path})
    local pipe = io.popen(cmd .. " 2>/dev/null")
    if not pipe then return end
    local raw = pipe:read(524289)
    pipe:close()
    if not raw or #raw > 524288 then return end
    local ok, data = pcall(json.decode, raw)
    if ok and type(data) == "table" then return data end
end

function L.search(query)
    local data = get("v2/search?q=" .. util.urlEncode(query))
    if not data then return end
    local tracks = {}
    for _, t in ipairs(data) do
        if type(t) == "table" and type(t.id) == "number" and t.id > 0
                and type(t.trackName) == "string" and type(t.artistName) == "string"
                and (t.hasPlainLyrics or t.hasSyncedLyrics) and not t.instrumental then
            table.insert(tracks, t)
        end
    end
    return tracks
end

function L.parse(data)
    if not data then return end
    local cues, lines, offset = {}, {}, 1
    if type(data.syncedLyrics) == "string" then
        for row in data.syncedLyrics:gmatch("[^\r\n]+") do
            local text = row:gsub("^%s*", ""):gsub("%[%d+:%d+%.?%d*%]", ""):match("^%s*(.-)%s*$")
            if text ~= "" then
                for m, sec in row:gmatch("%[(%d+):(%d+%.?%d*)%]") do
                    local at = tonumber(m)*60 + tonumber(sec)
                    if at < 86400 then table.insert(cues, { at=at, text=text }) end
                end
            end
        end
    end
    if #cues > 0 and #cues <= 1000 then
        table.sort(cues, function(a,b) return a.at < b.at end)
        for i, cue in ipairs(cues) do
            lines[i] = cue.text
            cue.pos = offset
            cue.len = #util.splitToChars(cue.text)
            offset = offset + cue.len + 1
            if offset > 50000 then return end
        end
        return { text=table.concat(lines, "\n") .. "\n", cues=cues }
    end
    local text = data.plainLyrics
    if type(text) == "string" and #text <= 50000 and text:find("%S") then
        return { text=text, cues={} }
    end
end

function L.load(track)
    return L.parse(get("get/" .. string.format("%d", track.id)))
end

local function notice(text)
    require("ui/uimanager"):show(require("ui/widget/infomessage"):new{ text=text, timeout=3 })
end

local function loadOnline(dash, label, fetch, done)
    local UI = require("ui/uimanager")
    dash:whenOnline(function()
        local progress = require("ui/widget/infomessage"):new{ text=label }
        UI:show(progress)
        UI:forceRePaint()
        local ok, result = pcall(fetch)
        UI:close(progress)
        if ok and result then done(result)
        else notice("Could not load lyrics. Check Wi-Fi or try another song.") end
    end)
end

-- Character offsets include line breaks. A long lyric can occupy several
-- display rows, all of which should have the same contrast.
function L.cueRows(rows, cue)
    local first, last = 1, 1
    for i, row in ipairs(rows) do
        if row.offset >= cue.pos + cue.len then break end
        if row.offset <= cue.pos then first = i end
        last = i
    end
    return first, last
end

local function styleLyrics(viewer)
    -- TextViewer has no bold or line-height options. Reflow only this
    -- instance's text box when opening the viewer or changing typography.
    local scroll, box = viewer.scroll_widget, viewer.box_widget
    box:free()
    box.charlist = nil
    box._face_adjusted = false
    box.bold = true
    box.line_height = .88
    box:init()
    scroll.v_scroll_bar.enable = box:getVisLineCount() < box:getAllLineCount()
    scroll.v_scroll_bar.height = box:getTextHeight()
    scroll[1]:resetLayout()
    scroll.v_scroll_bar:set(box:getVisibleHeightRatios())
    local paint = box.paintTo
    box.paintTo = function(self, bb, x, y)
        paint(self, bb, x, y)
        if not self.active_first then return end
        local top, pitch, count = self.virtual_line_num, self.line_height_px, self.lines_per_page
        local before = math.min(count, math.max(0, self.active_first - top))
        local after = math.min(count, math.max(0, self.active_last + 1 - top))
        if before > 0 then bb:lightenRect(x, y, self.width, before * pitch, .55) end
        if after < count then
            bb:lightenRect(x, y + after * pitch, self.width, (count - after) * pitch, .28)
        end
    end
end

local function readSong(dash, song, title)
    local UI = require("ui/uimanager")
    local Screen = require("device").screen
    local viewer, tick
    local running, elapsed, index = false, 0, 0
    local cues = song.cues
    local function pause()
        if running then
            elapsed = clock() - running
            running = false
        end
        UI:unschedule(tick)
    end
    local function label()
        local b = viewer.button_table:getButtonById("timer")
        b:setText(running and "Pause" or (elapsed > 0 and "Resume" or "Start"), b.width)
        b:refresh()
    end
    local function highlight(cue)
        local box = viewer.box_widget
        local rows = box.vertical_string_list
        local first, last = L.cueRows(rows, cue)
        box.active_first, box.active_last = first, last
        local space = math.max(0, box.lines_per_page - (last - first + 1))
        local target = math.max(1, math.min(first - math.floor(space / 2), #rows - box.lines_per_page + 1))
        if box.virtual_line_num ~= target then
            box:scrollLines(target - box.virtual_line_num)
            viewer.scroll_widget:updateScrollBar(true)
        end
        UI:setDirty(viewer, "partial", box.dimen)
    end
    tick = function()
        if not running then return end
        local now = clock() - running
        local n = index
        while cues[n+1] and cues[n+1].at <= now do n = n + 1 end
        if n ~= index then
            index = n
            highlight(cues[n])
        end
        if cues[n+1] then
            UI:scheduleIn(math.max(.12, cues[n+1].at - now), tick)
        else
            running, elapsed, index = false, 0, 0
        end
        label()
    end
    local function seek(delta)
        local resume = running
        pause()
        index = math.min(#cues, math.max(1, index + delta))
        local cue = cues[index]
        elapsed = cue.at
        highlight(cue)
        if resume then running = clock() - elapsed; tick() else label() end
    end
    local buttons = {}
    if #cues > 0 then
        buttons = {
            {text="−1 line", callback=function() seek(-1) end},
            {text="Start", id="timer", callback=function()
                if running then pause(); label() else running = clock() - elapsed; tick() end
            end},
            {text="+1 line", callback=function() seek(1) end},
        }
    end
    table.insert(buttons, {text="Search", callback=function() viewer:onClose(); L.open(dash) end})
    table.insert(buttons, {text="Close", callback=function() viewer:onClose() end})
    viewer = require("ui/widget/textviewer"):new{
        title=title, text=song.text, width=Screen:getWidth(), height=Screen:getHeight(),
        text_type="trmnl_lyrics",
        text_types={trmnl_lyrics={font_size=DEFAULT_SIZE, monospace_font=false, justified=false}},
        text_padding=Screen:scaleBySize(22),
        title_shrink_font_to_fit=true, force_txt=true, buttons_table={buttons},
        close_callback=pause,
    }
    styleLyrics(viewer)
    if cues[1] then highlight(cues[1]) end
    -- The generic viewer caps the font picker at 30. Keep the larger range
    -- and saved preferences local to this viewer, including untimed songs.
    viewer.onShowMenu = function(self)
        local menu
        local function redraw()
            self:reinit()
            styleLyrics(self)
            if cues[1] then highlight(cues[math.max(1, index)]) end
            if #cues > 0 then label() end
        end
        local function toggle(field, name)
            return {{text=name, align="left", checked_func=function() return self[field] end,
                callback=function()
                    UI:close(menu)
                    self[field] = not self[field]
                    redraw()
                end}}
        end
        menu = require("ui/widget/buttondialog"):new{
            shrink_unneeded_width=true,
            anchor=function() return self.titlebar.left_button.image.dimen end,
            buttons={
                {{text="Font size: " .. self.text_font_size, align="left", callback=function()
                    UI:close(menu)
                    UI:show(require("ui/widget/spinwidget"):new{
                        title_text="Lyrics font size", value=self.text_font_size,
                        value_min=12, value_max=60, default_value=DEFAULT_SIZE,
                        callback=function(spin)
                            self.text_font_size = spin.value
                            redraw()
                        end,
                    })
                end}},
                toggle("monospace_font", "Monospace font"),
                toggle("justified", "Justify"),
            },
        }
        UI:show(menu)
    end
    viewer.onSuspend = function() pause(); if #cues > 0 then label() end end
    local close = viewer.onCloseWidget
    viewer.onCloseWidget = function(self) pause(); close(self) end
    UI:show(viewer)
end

local function results(dash, tracks)
    if #tracks == 0 then return notice("No lyrics found. Try just the song title.") end
    local UI = require("ui/uimanager")
    local buttons, dialog = {}
    for _, t in ipairs(tracks) do
        local title = t.trackName .. " · " .. t.artistName
        local seconds = math.floor(tonumber(t.duration) or 0)
        local desc = string.format("%s  %d:%02d%s", title, math.floor(seconds/60), seconds%60,
            t.hasSyncedLyrics and "  • Timed" or "")
        table.insert(buttons, {{ text=desc, callback=function()
            UI:close(dialog)
            loadOnline(dash, "Loading lyrics…", function() return L.load(t) end,
                function(song) readSong(dash, song, title) end)
        end }})
    end
    table.insert(buttons, {{text="Search again", callback=function() UI:close(dialog); L.open(dash) end},
        {text="Close", callback=function() UI:close(dialog) end}})
    dialog = require("ui/widget/buttondialog"):new{
        title="Choose a recording  ·  LRCLIB", width=math.floor(require("device").screen:getWidth()*.96),
        buttons=buttons,
    }
    UI:show(dialog)
end

function L.open(dash)
    local UI = require("ui/uimanager")
    local dialog
    dialog = require("ui/widget/inputdialog"):new{
        title="Find lyrics  ·  LRCLIB", input_hint="Song title and artist",
        buttons={{
            {text="Cancel", id="close", callback=function() UI:close(dialog) end},
            {text="Search", is_enter_default=true, callback=function()
                local q = dialog:getInputText():match("^%s*(.-)%s*$")
                if #q < 1 or #q > 200 then return notice("Enter a short title or artist.") end
                UI:close(dialog)
                loadOnline(dash, "Searching LRCLIB…", function() return L.search(q) end,
                    function(tracks) results(dash, tracks) end)
            end},
        }},
    }
    UI:show(dialog)
    dialog:onShowKeyboard()
end

return L
