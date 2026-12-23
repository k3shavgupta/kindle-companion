-- The simpler screens for the Web Browser plugin.
-- install() replaces a few functions of the upstream plugin, so main.lua itself
-- needs only two small changes and upstream updates stay easy to merge.
-- (Added in kindle-companion, 23 Dec 2026; not part of the upstream plugin.)

local ButtonDialog = require("ui/widget/buttondialog")
local ConfirmBox = require("ui/widget/confirmbox")
local InfoMessage = require("ui/widget/infomessage")
local InputDialog = require("ui/widget/inputdialog")
local Menu = require("ui/widget/menu")
local UIManager = require("ui/uimanager")
local logger = require("logger")
local _ = require("gettext")

local MarkdownViewer = require("webbrowser_markdown_viewer")
local PageText = require("webbrowser_pagetext")
local ResultsView = require("webbrowser_results")
local SiteHttp = require("webbrowser_site_adapters._http")
local Utils = require("webbrowser_utils")

-- Load these while KOReader is still loading the plugin: afterwards its folder
-- may no longer be searched for files.
require("webbrowser_site_adapters"):list()

local UI = {}

local function trim(s) return ((s or ""):gsub("^%s+", ""):gsub("%s+$", "")) end

-- Shows `text` while `work` runs. The forced repaint matters: the network call
-- blocks the screen, so without it the message would never be drawn.
local function busy(text, work)
    local info = InfoMessage:new{ text = text, dismissable = false }
    UIManager:show(info)
    UIManager:forceRePaint()
    local results = { pcall(work) }
    UIManager:close(info)
    if not results[1] then
        logger.warn("webbrowser:", results[2])
        return nil, _("Something went wrong while loading. Try again.")
    end
    return results[2], results[3], results[4]
end

local function get(url, headers)
    -- First number: longest silence allowed. Second: longest wait in all.
    return SiteHttp.get(url, headers, { timeout = 20, maxtime = 30 })
end

-- Used in place of upstream's fetch_markdown. Returns text, message, title.
function UI.fetch(url)
    local target = url:gsub("^https://r%.jina%.ai/", "")
    return busy(string.format(_("Opening %s…"), PageText.site(target)), function()
        local text, extra = PageText.load(target, get)
        if text then return text, nil, extra end
        return nil, extra
    end)
end

local ENDINGS = {}
for ending in ("com org net in io ai co uk gov edu info me tv app dev us ca de fr eu au news wiki blog"):gmatch("%S+") do
    ENDINGS[ending] = true
end

-- "bbc.com/news" is an address. "best biryani" and "node.js" are searches.
function UI.isAddress(text)
    if text:find("%s") then return false end
    if text:match("^https?://.") then return true end
    local host = text:match("^([%w%-]+%.[%w%-%.]+)$") or text:match("^([%w%-]+%.[%w%-%.]+)[:/?#]")
    if not host then return false end
    return host:match("^www%.") ~= nil or ENDINGS[(host:match("%.(%a+)$") or ""):lower()] == true
end

-- What went wrong with a search, in words that say what to do.
function UI.searchProblem(err, engine)
    local text = tostring(err or ""):lower()
    if text:find("unauthorized") or text:find("api key") or text:find("401") then
        return _("The search key was not accepted. On the Mac, run “Set Kindle search key”, then restart KOReader.")
    elseif text:find("usage limit") or text:find("432") or text:find("433") then
        return _("This month's free searches are used up. They start again next month.")
    elseif text:find("429") then
        return _("Too many searches in a short time. Wait a minute, then try again.")
    elseif err then
        return _("The search did not get through. Check Wi-Fi, then try again.")
    elseif engine == "duckduckgo" then
        return _("No results. DuckDuckGo often blocks the Kindle. A Tavily key fixes that: on the Mac, run “Set Kindle search key”.")
    end
    return _("No results. Check the spelling, or try fewer words.")
end

function UI.install(WebBrowser)
    local config_ok, CONFIG = pcall(require, "webbrowser_configuration")
    if not config_ok then return end  -- upstream explains the missing file itself

    -------------------------------------------------------------- search box
    function WebBrowser:showSearchDialog(initial)
        if self.search_dialog then
            UIManager:close(self.search_dialog)
            self.search_dialog = nil
        end
        local function leave(action)
            return function()
                local text = trim(self.search_dialog:getInputText())
                UIManager:close(self.search_dialog)
                self.search_dialog = nil
                if action then action(text) end
            end
        end
        self.search_dialog = InputDialog:new{
            title = _("Search the web"),
            input = type(initial) == "string" and initial or "",
            input_hint = _("Words, or an address like bbc.com"),
            title_bar_left_icon = "appbar.settings",
            title_bar_left_icon_tap_callback = function()
                self.search_dialog:onCloseKeyboard()
                self:showEngineSettings()
            end,
            buttons = {
                {
                    { text = _("Past searches"), callback = leave(function() self:showSearchHistoryDialog() end) },
                    { text = _("Past pages"), callback = leave(function() self:showWebsiteHistoryDialog() end) },
                    { text = _("Bookmarks"), callback = leave(function() self:showBookmarksDialog() end) },
                },
                {
                    { text = _("Cancel"), id = "close", callback = leave() },
                    { text = _("Search"), is_enter_default = true, callback = function()
                        if trim(self.search_dialog:getInputText()) == "" then return end
                        leave(function(text)
                            if UI.isAddress(text) then
                                self:openDirectUrl(text)
                            else
                                self:runWhenReachable(nil, function() self:performSearch(text) end)
                            end
                        end)()
                    end },
                },
            },
        }
        UIManager:show(self.search_dialog)
        self.search_dialog:onShowKeyboard()
    end

    function WebBrowser:performSearch(query)
        local engine, engine_config, engine_name = self:getSearchEngineModule()
        local results, err = busy(string.format(_("Searching for “%s”…"), query), function()
            return engine.search(query, engine_config)
        end)
        if not results or #results == 0 then
            UIManager:show(ConfirmBox:new{
                text = UI.searchProblem(err, engine_name),
                icon = "notice-info",
                ok_text = _("Edit search"),
                ok_callback = function() self:showSearchDialog(query) end,
                cancel_text = _("Close"),
            })
            return
        end
        self:showResultsMenu(query, results, self:getSearchEngineDisplayName(), engine_name, { engine_config = engine_config })
    end

    ----------------------------------------------------------------- results
    local upstreamResults = WebBrowser.showResultsMenu
    function WebBrowser:showResultsMenu(query, results, engine_display, engine_name, options)
        engine_name = engine_name or self:getSelectedEngineName()
        -- These engines fetch more pages from the network; upstream's list handles that.
        if engine_name == "google_api" or engine_name == "brave_api" or engine_name == "kiwix" then
            return upstreamResults(self, query, results, engine_display, engine_name, options)
        end
        options = options or {}
        self:closeResults()
        self.last_results = {
            query = query, items = results, engine_display = engine_display, engine_name = engine_name,
        }
        if not options.skip_history_record then
            self:addSearchHistoryEntry(query, results, engine_display, engine_name, options.timestamp)
        end
        self.results_menu = ResultsView:new{
            query = query,
            results = results,
            per_page = CONFIG.results_per_page or 5,
            on_open = function(result) self:openResult(result) end,
            on_options = function(result) self:showResultActions(result) end,
            on_search = function(text) self:showSearchDialog(text) end,
            close_callback = function() self.results_menu = nil end,
        }
        UIManager:show(self.results_menu, "full")
    end

    function WebBrowser:closeResults()
        if self.results_menu then
            UIManager:close(self.results_menu)
            self.results_menu = nil
        end
    end

    function WebBrowser:showResultActions(result)
        local url = Utils.decode_result_url(result.url or result.gateway_url or result.source_url)
        local title = PageText.tidy(result.title)
        local dialog
        local function item(text, action)
            return { { text = text, callback = function()
                UIManager:close(dialog)
                action()
            end } }
        end
        dialog = ButtonDialog:new{
            title = title .. "\n" .. PageText.site(url),
            buttons = {
                item(_("Open page"), function() self:openResult(result) end),
                item(_("Bookmark"), function()
                    local _added, message = self:addBookmarkEntry(url, title, _("Bookmark URL is missing."))
                    if message and message ~= "" then
                        UIManager:show(InfoMessage:new{ text = message, timeout = 2 })
                    end
                end),
                item(_("Save for offline"), function()
                    self:runWhenReachable(url, function()
                        self:saveExternalUrl(url, { title = title, source = "search", action = "save" })
                    end)
                end),
            },
        }
        UIManager:show(dialog)
    end

    ------------------------------------------------------------------- lists
    -- One full-screen list for past searches, past pages and bookmarks.
    -- Tap opens an entry. Hold offers to delete it.
    function WebBrowser:closeList()
        if self.list_menu then
            UIManager:close(self.list_menu)
            self.list_menu = nil
        end
    end

    -- entries: { text, note, open = function() } ; remove(index or nil for all)
    function WebBrowser:showList(title, entries, empty_text, remove, again)
        self:closeList()
        if #entries == 0 then
            UIManager:show(InfoMessage:new{ text = empty_text })
            return
        end
        local items = {}
        for i, entry in ipairs(entries) do
            items[i] = { text = entry.text, mandatory = entry.note, open = entry.open, index = i }
        end
        local function deleteAnd(index)
            remove(index)
            self:closeList()
            if index and #entries > 1 then again() end
        end
        self.list_menu = Menu:new{
            title = title,
            subtitle = _("Tap to open. Hold to delete."),
            item_table = items,
            items_per_page = 9,  -- tall rows, easy to hit
            multilines_show_more_text = true,
            is_borderless = true,
            is_popout = false,
            covers_fullscreen = true,
            onMenuSelect = function(_menu, item) item.open() return true end,
            onMenuHold = function(_menu, item)
                local dialog
                dialog = ButtonDialog:new{
                    title = item.text,
                    buttons = {
                        { { text = _("Delete"), callback = function() UIManager:close(dialog) deleteAnd(item.index) end } },
                        { { text = _("Delete all"), callback = function()
                            UIManager:close(dialog)
                            UIManager:show(ConfirmBox:new{
                                text = string.format(_("Delete everything in “%s”?"), title),
                                ok_text = _("Delete all"),
                                ok_callback = function() deleteAnd(nil) end,
                            })
                        end } },
                    },
                }
                UIManager:show(dialog)
                return true
            end,
            close_callback = function() self.list_menu = nil end,
        }
        UIManager:show(self.list_menu, "full")
    end

    local function when(timestamp)
        if type(timestamp) ~= "number" then return nil end
        if os.date("%Y%j", timestamp) == os.date("%Y%j") then return os.date("%H:%M", timestamp) end
        return (os.date("%d %b", timestamp):gsub("^0", ""))
    end

    -- Removes one entry, or all of them, from a history or bookmark store.
    local function removeFrom(store, entries, index)
        local ids = {}
        for i, entry in ipairs(entries) do
            if not index or i == index then ids[#ids + 1] = entry.id end
        end
        store:removeByIds(ids)
    end

    function WebBrowser:showSearchHistoryDialog()
        local store = self:getSearchHistoryStore()
        local shown, entries, seen = {}, {}, {}
        for _i, entry in ipairs(store:getAll()) do
            local key = (entry.query or ""):lower()
            if key ~= "" and not seen[key] then  -- the same search once
                seen[key] = true
                shown[#shown + 1] = entry
                entries[#entries + 1] = { text = entry.query, note = when(entry.timestamp), open = function()
                    self:closeList()
                    -- A fresh search when online. Offline, what was found last time.
                    if require("ui/network/manager"):isOnline() then
                        self:performSearch(entry.query)
                    else
                        self:showSearchHistoryEntry(entry)
                    end
                end }
            end
        end
        self:showList(_("Past searches"), entries, _("No past searches yet."), function(index)
            local all, ids = store:getAll(), {}
            for _i, entry in ipairs(all) do
                if not index or (entry.query or ""):lower() == shown[index].query:lower() then ids[#ids + 1] = entry.id end
            end
            store:removeByIds(ids)
        end, function() self:showSearchHistoryDialog() end)
    end

    function WebBrowser:showWebsiteHistoryDialog()
        local all, entries = self:getWebsiteHistoryEntries(), {}
        for i, entry in ipairs(all) do
            entries[i] = { text = entry.title or entry.url, note = when(entry.timestamp), open = function()
                self:openDirectUrl(entry.url)
            end }
        end
        self:showList(_("Past pages"), entries, _("No past pages yet."), function(index)
            removeFrom(self:getWebsiteHistoryStore(), all, index)
        end, function() self:showWebsiteHistoryDialog() end)
    end

    function WebBrowser:showBookmarksDialog()
        local all, entries = self:getBookmarks(), {}
        for i, entry in ipairs(all) do
            local url = entry.source_url or entry.url
            entries[i] = { text = entry.title or url, note = PageText.site(Utils.decode_result_url(url)), open = function()
                self:openBookmarkEntry(entry)
            end }
        end
        self:showList(_("Bookmarks"), entries, _("No bookmarks yet. Open a page, then tap Options and “Bookmark this page”."), function(index)
            removeFrom(self:getBookmarksStore(), all, index)
        end, function() self:showBookmarksDialog() end)
    end

    ------------------------------------------------------------------- pages
    -- Fetches one page and shows it. The screen underneath stays open, so a
    -- failure or "Back" returns to exactly where the reader was.
    function WebBrowser:openPage(url, title, context, action)
        local text, err, found_title = UI.fetch(url)
        if not text then
            self:handleFetchError(err)
            return
        end
        if found_title and found_title ~= "" then title = found_title end
        self:recordWebsiteVisit(url, PageText.tidy(title or url), { source = context, action = action or "open" })
        self:showMarkdownPage({
            title = title or url,
            source_url = url,
            gateway_url = Utils.ensure_markdown_gateway(url),
            markdown = text,
            source_context = context,
        }, true, true)
    end

    local upstreamOpenResult = WebBrowser.openResult
    function WebBrowser:openResult(result)
        if not self:isMarkdownRender() then return upstreamOpenResult(self, result) end
        local url = Utils.decode_result_url(result.url or result.gateway_url or result.source_url)
        self:runWhenReachable(url, function()
            self:openPage(url, result.title, "search")
        end)
    end

    local upstreamOpenDirect = WebBrowser.openDirectUrl
    function WebBrowser:openDirectUrl(input)
        if not self:isMarkdownRender() then return upstreamOpenDirect(self, input) end
        local url = self:normalizeUrlInput(input)
        if not url then
            UIManager:show(InfoMessage:new{ text = _("That is not a web address."), timeout = 3 })
            return
        end
        self:runWhenReachable(url, function()
            self:openPage(url, nil, "direct")
        end)
    end

    local upstreamOpenBookmark = WebBrowser.openBookmarkEntry
    function WebBrowser:openBookmarkEntry(entry, bookmarks, store)
        local saved = entry and (entry.source_url or entry.url)
        if not self:isMarkdownRender() or not saved or saved == "" then
            return upstreamOpenBookmark(self, entry, bookmarks, store)
        end
        local url = Utils.decode_result_url(saved) or saved
        self:runWhenReachable(url, function()
            self:openPage(url, entry.title, "bookmarks")
        end)
    end

    function WebBrowser:onLinkTapped(link)
        if link == "" or link:sub(1, 1) == "#" or not self.current_page then return end
        local url = Utils.absolute_url(self.current_page.source_url, link)
        if not url or not url:match("^https?://") then return end
        local context = self.current_page.source_context
        self:runWhenReachable(url, function()
            self:openPage(url, nil, context, "markdown_link")
        end)
    end

    function WebBrowser:showMarkdownPage(page, push_history)
        if push_history and self.current_page then
            table.insert(self.history, self.current_page)
        end
        if self.markdown_viewer then UIManager:close(self.markdown_viewer) end
        self.current_page = page
        local back = _("Close")
        if #self.history > 0 then
            back = _("Back")
        elseif self.list_menu then
            back = _("Back")
        elseif self.results_menu then
            back = _("Results")
        end
        self.markdown_viewer = MarkdownViewer:new{
            title = page.title or page.source_url,
            source_url = page.source_url,
            markdown = page.markdown,
            font_size = self.settings:readSetting("page_font_size"),
            back_text = back,
            on_back = function() self:onBack() end,
            on_link = function(link) self:onLinkTapped(link) end,
            on_close = function() self:onViewerClosed() end,
            on_save = function() self:onSaveCurrentPage() end,
            on_bookmark = function() self:onBookmarkCurrentPage() end,
            on_font_size = function(size)
                self.settings:saveSetting("page_font_size", size)
                self.settings:flush()
            end,
        }
        UIManager:show(self.markdown_viewer, "full")
    end

    -- One step back: the earlier page, else the list or results underneath.
    function WebBrowser:onBack()
        if #self.history > 0 then
            self:showMarkdownPage(table.remove(self.history), false)
            return
        end
        if self.markdown_viewer then UIManager:close(self.markdown_viewer, "full") end
        self.markdown_viewer = nil
        self.current_page = nil
    end

    -- The X leaves the browser altogether, back to the book.
    function WebBrowser:onViewerClosed()
        self.markdown_viewer = nil
        self.current_page = nil
        self.history = {}
        self:closeList()
        self:closeResults()
    end

    function WebBrowser:handleFetchError(err)
        UIManager:show(InfoMessage:new{ text = err or _("This page did not open. Try another result."), timeout = 10 })
        if self.results_menu then UIManager:setDirty(self.results_menu, "ui") end
    end
end

return UI
