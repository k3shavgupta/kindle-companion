-- The dashboard supplies a selection, never a download URL or a local path.
-- Use the same edition names and storage reserve as Sync Apple Books.command.
local lfs = require("libs/libkoreader-lfs")
local Books = { dir = "/mnt/us/documents/Apple Books" }

local function edition(name)
    if type(name) ~= "string" or #name > 255 or name:find("[/\\%c]") or name:sub(1,1) == "." then return end
    local id, ext = name:match("^.+ %- ([a-f0-9]+)%.([a-z]+)$")
    if id and #id == 16 and (ext == "epub" or ext == "pdf") then return id, ext end
end

-- Seed the native per-book controls once, before ReaderUI reads them.
-- Later adjustments in KOReader belong to the reader, including style tweaks.
function Books:applyLayout(ui)
    local settings = ui.doc_settings
    local path = ui.document and ui.document.file
    if not path or not settings or path:sub(1, #self.dir+1) ~= self.dir.."/" then return end
    local _, ext = edition(path:sub(#self.dir+2))
    local version = settings:readSetting("aviato_layout_applied")
    if ext ~= "epub" or (version and version ~= true) then return end

    -- Version 1 stored a boolean. Only upgrade values it originally supplied.
    local function seed(key, old, new)
        local current = settings:readSetting(key)
        if current == nil or (version == true and current == old) then
            settings:saveSetting(key, new)
        end
    end
    seed("font_face", "Noto Serif", "Bookerly")
    seed("copt_font_size", 26, 28)
    seed("copt_line_spacing", 110, 120)
    seed("copt_t_page_margin", 22, 26)
    seed("copt_b_page_margin", 20, 24)
    local sides = settings:readSetting("copt_h_page_margins")
    if not sides or (version == true and sides[1] == 22 and sides[2] == 22) then
        settings:saveSetting("copt_h_page_margins", {32, 32})
    end
    if not version then
        seed("hyphenation", nil, false)
        local tweaks = settings:readSetting("style_tweaks") or {}
        for _, key in ipairs({"font_family_all_inherit", "lineheight_all_inherit", "text_align_most_left"}) do
            if tweaks[key] == nil then tweaks[key] = true end
        end
        settings:saveSetting("style_tweaks", tweaks)
    end
    settings:saveSetting("aviato_layout_applied", 2)
end

-- Report only edition IDs. The first field identifies the book to resume.
function Books:header(ui)
    local last = ui.document and ui.document.file or G_reader_settings:readSetting("lastfile")
    local ids = { "-" }
    if lfs.symlinkattributes(self.dir, "mode") == "directory" then
        for name in lfs.dir(self.dir) do
            local id = edition(name)
            if id and lfs.symlinkattributes(self.dir.."/"..name, "mode") == "file" then
                ids[#ids+1] = id
                if last == self.dir.."/"..name then ids[1] = id end
            end
        end
    end
    return table.concat(ids, ",")
end

-- A catalog named "Aviato" in KOReader's OPDS list wins. Otherwise use the sign-in
-- that setup_kindle.py put next to this plugin, with the dashboard's own address.
local function catalog(display)
    local settings = require("luasettings"):open(require("datastorage"):getSettingsDir().."/opds.lua")
    for _, entry in ipairs(settings:readSetting("servers", {})) do
        if entry.title == "Aviato" and entry.url and entry.url:match("^https?://[^/]+/opds$")
                and entry.username and entry.password then
            return entry
        end
    end
    local dir, url = display:getPluginDir(), display.settings.base_url
    local file = dir and io.open(dir .. "library.txt", "r")
    if not file then return end
    local username, password = file:read("*l"), file:read("*l")
    file:close()
    if username and password and url and url:match("^https?://") then
        return { url = url:gsub("/+$", "") .. "/opds", username = username, password = password }
    end
end

-- Runs in a cancellable child. Stream directly to disk even for large PDFs.
local function download(entry, tmp, id, ext, size)
    local http = require("socket.http")
    local socketutil = require("socketutil")
    local hash = require("ffi/sha2").sha256()
    local file = io.open(tmp, "wb")
    if not file then return "Could not create the download file." end
    local bytes = 0
    socketutil:set_timeout(socketutil.FILE_BLOCK_TIMEOUT, 900)
    local ok, code = http.request{
        url = entry.url.."/file/"..id.."."..ext,
        user = entry.username, password = entry.password, redirect = false,
        headers = { ["Accept-Encoding"] = "identity" },
        sink = function(chunk)
            if chunk then
                bytes = bytes + #chunk
                if bytes > size or not file:write(chunk) then return nil, "write failed" end
                hash(chunk)
            end
            return 1
        end,
    }
    socketutil:reset_timeout()
    local closed = file:close()
    if code == 401 then return "Check the Aviato sign-in in the OPDS catalog." end
    if code == 404 then return "Book unavailable. Tap Books to refresh the list." end
    if not closed or ok ~= 1 or code ~= 200 or bytes ~= size or hash():sub(1,16) ~= id then
        return "Download incomplete. Check Wi-Fi and tap the book again."
    end
    return "ready"
end

local function read(display, path)
    -- Closing the overlay stops its timers and releases its keep-awake lock.
    display.image_widget.onGestureClose()
    local ui = display.ui
    if ui.document then
        if ui.document.file ~= path then ui:switchDocument(path) end
    else
        ui:openFile(path)
    end
end

function Books:open(display, zone)
    local id, ext = edition(zone.name)
    local size = tonumber(zone.size)
    if not id or not size or size <= 0 or size ~= math.floor(size) then
        return display:showError("Invalid book. Tap Books to refresh the list.")
    end
    local path = self.dir.."/"..zone.name
    if not lfs.symlinkattributes(self.dir) then lfs.mkdir(self.dir) end
    if lfs.symlinkattributes(self.dir, "mode") ~= "directory" then
        return display:showError("Cannot open the Apple Books folder.")
    end
    local existing = lfs.symlinkattributes(path)
    if existing then
        if existing.mode == "file" and existing.size == size then return read(display, path) end
        return display:showError("A different file has this name. Check the Apple Books folder.")
    end

    local entry = catalog(display)
    if not entry then return display:showError("No library sign-in on this Kindle. Run setup_kindle.py install again.") end
    local _, free = require("ffi/util").df(self.dir)
    if free < size + 256 * 1024 * 1024 then
        return display:showError("Free some space on your Kindle before downloading this book.")
    end

    local tmp = self.dir.."/.trmnl-"..id..".part"
    if lfs.symlinkattributes(tmp) and not os.remove(tmp) then
        return display:showError("Could not clear the previous incomplete download.")
    end
    local widget = display.image_widget
    display:cancelPendingWork()
    display:scheduleNextRefresh() -- keep normal retries if Wi-Fi never comes up
    display:whenOnline(function()
        if display.image_widget ~= widget then return end
        display:unscheduleRefreshTask()
        local trapper = require("ui/trapper")
        trapper:wrap(function()
            local done, result = trapper:dismissableRunInSubprocess(function()
                return download(entry, tmp, id, ext, size)
            end, "Downloading book…\nTap to cancel", true)
            if done and result == "ready" and display.image_widget == widget
                    and not lfs.symlinkattributes(path) and os.rename(tmp, path) then
                return read(display, path)
            end
            os.remove(tmp)
            if done then
                display:showError(result and result ~= "ready" and result or "Could not save this book.")
            end
            display:scheduleNextRefresh()
        end)
    end)
end

return Books
