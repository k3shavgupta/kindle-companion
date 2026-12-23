--[[
Aviato Reader plugin for KOReader.

- "Ask Claude" (dashboard and Tools menu) sends a typed question to the Claude
  CLI on Aviato, with or without a book open. Nothing from the book is sent.
- "Ask Aviato" in the highlight menu. Only the selected text and up to 60 words
  BEFORE it are sent, so the server never sees later parts of the book.
- Hold the bottom-right corner in a book: "Ask AI about this page". It is the
  KOReader action "Aviato: Ask AI about this page", so it can be moved to any
  gesture under Settings > Taps and gestures.
- "Explain here" in the dictionary popup: the held word in its own sentence.
- Answers offer Simpler, Go deeper and questions to tap instead of typing.
- The TRMNL dashboard's "AI Reader" screen calls Aviato:dashboard(action) for
  Ask AI, Book memory, The Aviato Daily and Daily revision.
- The Aviato Daily opens as a real book with pages and a contents list (see
  dailybook.lua). It leaves KOReader's history when it closes, so "Back to book"
  and "Open last document" keep meaning the book, not the newspaper.
- Book memory sends only pages BEFORE the current one, as "[Page N]" blocks, and
  the answer quotes those exact lines. Nothing past the reader's page is read.
- Finished pages and new highlights go to Aviato for flashcards (Tools menu
  switch). They sit in a local outbox until the Kindle is online.
- Talks to Aviato through the dashboard's private bridge, or directly after PIN
  pairing (see link.lua). No API keys are stored on this device.
- Never modifies firmware or KOReader itself; remove the folder to uninstall.
]]
local ButtonDialog = require("ui/widget/buttondialog")
local Dispatcher = require("dispatcher")
local Event = require("ui/event")
local InfoMessage = require("ui/widget/infomessage")
local InputDialog = require("ui/widget/inputdialog")
local NetworkMgr = require("ui/network/manager")
local ReadHistory = require("readhistory")
local TextViewer = require("ui/widget/textviewer")
local Trapper = require("ui/trapper")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local lfs = require("libs/libkoreader-lfs")
local util = require("util")
local _ = require("gettext")
local logger = require("logger")
local Client = require("client")
local Daily = require("dailybook")
local Link = require("link")
local Outbox = require("outbox")
local Passages = require("passages")
local Companion = require("companion")

local Aviato = WidgetContainer:extend{
    name = "aviato",
    is_doc_only = false,
}

local HINDI = "सरल हिंदी में समझाएँ"

local ACTIONS = {
    { id = "explain_simple", label = _("Explain simply") },
    { id = "explain_hindi", label = HINDI },
    { id = "explain_hinglish", label = _("Explain in Hinglish") },
    { id = "example", label = _("Real-life example") },
    { id = "define", label = _("Define difficult words") },
    { id = "summarize", label = _("Summarize") },
    { id = "translate", label = _("Translate to Hindi"), target = "hi" },
    { id = "custom", label = _("Ask a question…") },
}

-- The API caps text at 6000 characters. Cut on a UTF-8 boundary so a Hindi
-- character is never split in half.
local function cut(s, limit)
    if type(s) ~= "string" or #s <= limit then return s end
    local pos = limit
    while pos > 1 and s:byte(pos + 1) and s:byte(pos + 1) >= 128 and s:byte(pos + 1) < 192 do pos = pos - 1 end
    return s:sub(1, pos)
end

local function message(text, timeout)
    -- Guards such as "open a book first" or "not set up" never reach Aviato, so without
    -- this line the only trace of them is what the reader saw on screen.
    -- Only these fixed UI strings and server error text are logged, never book text or answers.
    logger.info("Aviato: message:", (tostring(text):gsub("\n", " ")))
    UIManager:show(InfoMessage:new{ text = text, timeout = timeout })
end

-- A vertical list of choices; a nil callback just closes the list.
local function choose(title, actions)
    local dialog
    local buttons = {}
    for i, action in ipairs(actions) do
        buttons[i] = { {
            text = action[1],
            callback = function()
                UIManager:close(dialog)
                if action[2] then action[2]() end
            end,
        } }
    end
    dialog = ButtonDialog:new{ title = title, buttons = buttons }
    UIManager:show(dialog)
end

-- A text viewer whose buttons close it first, then act. rows = { { {label, fn}, ... }, ... }
local function view(title, text, rows, lang)
    local viewer
    local table_rows = {}
    for r, row in ipairs(rows) do
        table_rows[r] = {}
        for i, action in ipairs(row) do
            table_rows[r][i] = {
                text = action[1],
                callback = function()
                    UIManager:close(viewer)
                    if action[2] then action[2]() end
                end,
            }
        end
    end
    viewer = TextViewer:new{
        title = title,
        text = text,
        lang = lang,
        add_default_buttons = false,
        buttons_table = table_rows,
    }
    UIManager:show(viewer)
    return viewer
end

local function automatic()
    return G_reader_settings:readSetting("aviato_auto_cards") ~= false
end

function Aviato:init()
    self.settings = G_reader_settings:readSetting("aviato_reader") or {}
    self.ui.menu:registerToMainMenu(self)
    if self.ui.highlight then
        self.ui.highlight:addToHighlightDialog("12_aviato", function(this)
            return {
                text = _("Ask Aviato"),
                callback = function()
                    local text = util.cleanupSelectedText(this.selected_text.text)
                    -- Words before the selection only (never the words after it).
                    local before = this:getSelectedWordContext(60)
                    this:onClose()
                    self:showActions(text, before)
                end,
            }
        end)
    end
    -- One action for gestures. "reader" lists it for books only.
    Dispatcher:registerAction("aviato_ask_page",
        { category = "none", event = "AviatoAskPage", title = _("Aviato: Ask AI about this page"), reader = true })
    self:addDictionaryButton()
    -- Send anything left over from an earlier session once we are settled.
    Outbox.schedule(8)
end

function Aviato:onCloseWidget()
    if self.ui.highlight and self.ui.highlight.removeFromHighlightDialog then
        self.ui.highlight:removeFromHighlightDialog("12_aviato")
    end
end

-- The bottom-right corner hold (or any gesture given this action) lands here.
function Aviato:onAviatoAskPage()
    logger.info("Aviato: ask-page gesture")
    self:askPage()
    return true
end

function Aviato:addDictionaryButton()
    local dictionary = self.ui.dictionary
    if not (dictionary and dictionary.addToDictButtons) then return end
    dictionary:addToDictButtons{
        id = "aviato_explain",
        menu_text = _("Explain here (Aviato)"),
        text = _("Explain here"),
        insert_first = true,
        -- Only for a word held in the open book: a typed lookup has no sentence.
        show_func = function(popup)
            return not popup.is_wiki and self.ui.document ~= nil
                and popup.highlight ~= nil and popup.highlight.selected_text ~= nil
        end,
        callback = function(popup) self:explainWord(popup) end,
    }
end

function Aviato:save()
    G_reader_settings:saveSetting("aviato_reader", self.settings)
end

-- Every API call runs in a child process behind a "Tap to cancel" message, so a
-- slow answer never freezes the Kindle and the reader can always back out.
function Aviato:request(method, path, body, status, on_ok)
    if not Link.mode() then
        return message(_("Aviato Reader is not set up. Use the TRMNL dashboard, or pair this plugin under Tools > Aviato Reader."))
    end
    -- Logged before the Wi-Fi check: if Wi-Fi is off and never comes up, this is the only trace.
    logger.info("Aviato: request", method, path, "via", Link.mode(), "wifi:", NetworkMgr:isConnected() and "connected" or "off")
    NetworkMgr:runWhenConnected(function()
        Trapper:wrap(function()
            local done, r = Trapper:dismissableRunInSubprocess(function()
                return Link.request(method, path, body)
            end, status .. "   ·   " .. _("Tap to cancel"))
            if not done then return end
            if type(r) ~= "table" or r.err then
                return message(type(r) == "table" and r.err or _("Aviato did not reply. Try again."))
            end
            on_ok(r.data or {}, r.code)
        end)
    end)
end

-- ---------------------------------------------------------------- book info
function Aviato:bookInfo()
    local props = (self.ui and self.ui.doc_props) or {}
    local info = { title = props.display_title or props.title or _("Unknown book"), author = props.authors }
    if self.ui and self.ui.document then
        local page = self.ui:getCurrentPage()
        local total = self.ui.document:getPageCount()
        if page and total and total > 0 then info.percent = math.min(100, math.floor(page * 100 / total)) end
        if self.ui.toc and page then info.chapter = self.ui.toc:getTocTitleByPage(page) end
    end
    info.title = cut(info.title, 290)
    info.author = type(info.author) == "string" and cut(info.author, 190) or nil
    info.chapter = type(info.chapter) == "string" and info.chapter ~= "" and cut(info.chapter, 290) or nil
    return info
end

function Aviato:needBook(what)
    message(what .. "\n\n" .. _("Open a book in KOReader, then tap AI Reader on the dashboard again."))
end

-- ------------------------------------------------------------------ ask AI
-- One request table travels through every step, so an answer's buttons can ask again:
--   text, before   the passage, and words before it (never after it)
--   action         one of ACTIONS; question goes with "custom"
--   detail         "short", "long" (Go deeper) or "simple" (Simpler)
--   turns          earlier { q, a } pairs about this passage, for follow-ups
--   card           what to print on a flashcard when the question alone is unclear
local function with(r, changes)
    local out = {}
    for k, v in pairs(r) do out[k] = v end
    for k, v in pairs(changes) do out[k] = v end
    return out
end

function Aviato:showActions(text, before)
    local buttons = {}
    for _i, a in ipairs(ACTIONS) do
        table.insert(buttons, { a.label, function()
            local r = { text = text, before = before, action = a.id, target = a.target }
            if a.id == "custom" then self:askQuestion(r) else self:ask(r) end
        end })
    end
    if self.ui.document then
        table.insert(buttons, { _("Save for revision"), function() self:savePassage(text) end })
    end
    choose(cut(text, 120), buttons)
end

function Aviato:askQuestion(r)
    local dialog
    dialog = InputDialog:new{
        title = r.turns and _("Ask a follow-up") or _("Ask about this passage"),
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function()
                UIManager:close(dialog)
                -- Cancelling a follow-up brings back the answer it was about
                if r.back then r.back() end
            end },
            { text = _("Ask"), is_enter_default = true, callback = function()
                local q = dialog:getInputText()
                UIManager:close(dialog)
                if q and q:find("%S") then self:ask(with(r, { action = "custom", question = cut(q, 490) })) end
            end },
        } },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Aviato:ask(r, attempt)
    attempt = attempt or 1
    local info = self:bookInfo()
    local body = {
        title = info.title, author = info.author, chapter = info.chapter, percent = info.percent,
        before = cut(r.before, 5900), text = cut(r.text, 5900), action = r.action, question = r.question,
        target = r.target, detail = r.detail or "short", suggest = true,
    }
    -- An empty Lua table could be sent as {} instead of [], so leave it out
    if r.turns and #r.turns > 0 then body.history = r.turns end
    self:request("POST", "/api/ask", body, _("Asking Aviato"), function(data, code)
        if code == 202 then
            -- The answer is still being written on Aviato; the same request
            -- returns it from the cache once it is ready.
            if attempt < 6 then
                message(_("Still thinking. Checking again in 10 seconds."), 3)
                UIManager:scheduleIn(10, function() self:ask(r, attempt + 1) end)
            else
                message(_("Aviato is busy. Try again in a minute."))
            end
            return
        end
        self:showAnswer(r, data or {})
    end)
end

-- What was asked, in words: the next question's context, and a flashcard's front.
local function asked(r)
    if r.question and r.question ~= "" then return r.question end
    for _i, a in ipairs(ACTIONS) do
        if a.id == r.action then return a.label end
    end
    return _("Explain")
end

function Aviato:showAnswer(r, data)
    local answer = data.answer or ""
    if data.isDemo then answer = answer .. "\n\n" .. _("(Demo response: no AI model is configured on Aviato.)") end
    local hindi = r.action == "explain_hindi"
    local function again() self:showAnswer(r, data) end

    -- A follow-up carries the last three answers, so "and why?" makes sense.
    local turns = {}
    local old = r.turns or {}
    for i = math.max(1, #old - 1), #old do turns[#turns + 1] = old[i] end
    turns[#turns + 1] = { q = cut(asked(r), 490), a = cut(data.answer or "", 3900) }
    local follow = { text = r.text, before = r.before, action = "custom", turns = turns, card = nil, back = again }

    local rows, row = {}, {}
    -- Word lists and translations have no simpler or longer version.
    if r.action ~= "define" and r.action ~= "translate" then
        if r.detail ~= "simple" then
            table.insert(row, { _("Simpler"), function() self:ask(with(r, { detail = "simple" })) end })
        end
        if r.detail ~= "long" then
            table.insert(row, { _("Go deeper"), function() self:ask(with(r, { detail = "long" })) end })
        end
    end
    -- Keep English one tap away from Hindi, so names, dates and numbers can be checked.
    if hindi then
        table.insert(row, { _("English"), function() self:ask(with(r, { action = "explain_simple" })) end })
    elseif r.action == "explain_simple" then
        table.insert(row, { "हिंदी", function() self:ask(with(r, { action = "explain_hindi" })) end })
    end
    if #row > 0 then table.insert(rows, row) end
    -- Questions Aviato suggests: a tap instead of typing on the slow keyboard.
    local offered = 0
    for _i, q in ipairs(type(data.suggestions) == "table" and data.suggestions or {}) do
        if offered < 3 and type(q) == "string" and q:find("%S") then
            offered = offered + 1
            table.insert(rows, { { q, function() self:ask(with(follow, { question = q })) end } })
        end
    end
    table.insert(rows, {
        { _("Ask…"), function() self:askQuestion(follow) end },
        { _("Save…"), function() self:saveAnswer(r, answer, again) end },
        { self:dashboardOpen() and _("Close") or _("Back to book") },
    })
    view(hindi and "Aviato · हिंदी" or _("Aviato"), answer, rows, hindi and "hi" or nil)
end

function Aviato:saveAnswer(r, answer, back)
    local source = self:bookInfo().title
    choose(_("Save this answer"), {
        { _("Save flashcard"), function()
            local q = r.card or (r.question and r.question ~= "" and r.question) or (_("Explain: ") .. cut(r.text, 160))
            self:request("POST", "/api/cards", { question = cut(q, 990), answer = cut(answer, 1900), source = source },
                _("Saving"), function() message(_("Saved as a flashcard."), 2) end)
        end },
        { _("Save note"), function()
            self:request("POST", "/api/notes", { title = cut(r.text, 190), body = cut(answer, 9000), source = source },
                _("Saving"), function() message(_("Saved to notes."), 2) end)
        end },
        { _("Back to answer"), back },
    })
end

-- The page on screen. Opened by holding the bottom-right corner in a book, from
-- the Tools menu, or from the dashboard's "Ask AI".
function Aviato:askPage()
    if not self.ui.document then
        return self:openLastBook("reader_ask", _("Ask AI works on the book you are reading."))
    end
    local text = Passages.current(self.ui)
    if text == "" then
        return message(_("This page has no selectable text. Turn to a text page, or hold on a paragraph in the book and choose Ask Aviato."))
    end
    local function about(action) return function() self:ask{ text = text, action = action } end end
    choose(_("Ask AI about this page"), {
        { _("Explain this page simply"), about("explain_simple") },
        { HINDI, about("explain_hindi") },
        { _("Summarize this page"), about("summarize") },
        { _("Ask a question about this page"), function() self:askQuestion{ text = text } end },
        { _("Book memory: earlier pages"), function() self:bookMemory() end },
        { _("Ask Claude anything"), function() self:askClaude() end },
    })
end

-- Dictionary popup button: what the held word means in its own sentence.
function Aviato:explainWord(popup)
    local hl = popup.highlight
    local word = util.cleanupSelectedText(hl.selected_text.text)
    -- Read the words before it first: closing the popup clears the selection.
    local before = hl:getSelectedWordContext(60)
    popup:onClose()
    local sentence = Passages.sentence(self.ui, before, word)
    self:ask{
        text = sentence, before = before, action = "custom",
        question = cut(string.format(_("What does “%s” mean in this sentence?"), word), 490),
        card = string.format(_("What does “%s” mean in: %s"), word, sentence),
    }
end

-- -------------------------------------------------------------- ask claude
-- Any typed question, no book needed. turns = earlier { q, a } pairs of this
-- conversation, sent along so a follow-up like "and why?" makes sense.
function Aviato:askClaude(turns)
    turns = turns or {}
    local dialog
    dialog = InputDialog:new{
        title = #turns > 0 and _("Follow-up for Claude") or _("Ask Claude"),
        input = self.claude_draft or "", -- a question that failed to send is kept, so it need not be typed again
        input_hint = _("Type any question"),
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Ask"), is_enter_default = true, callback = function()
                local q = dialog:getInputText() or ""
                if not q:find("%S") then return end
                UIManager:close(dialog)
                q = cut(q, 990)
                self.claude_draft = q
                -- One id per question: asking again with it picks up the same answer
                self:sendClaude(turns, q, os.time() .. "-" .. math.random(100000, 999999), 1)
            end },
        } },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Aviato:sendClaude(turns, q, id, attempt)
    local body = { id = id, question = q }
    if #turns > 0 then body.history = turns end -- an empty Lua table could be sent as {} instead of []
    self:request("POST", "/api/claude", body, _("Asking Claude"), function(data, code)
        if code == 202 then
            -- Web searches can take a while. Aviato keeps working on it.
            if attempt < 6 then
                message(_("Claude is still working. Checking again in 5 seconds."), 3)
                UIManager:scheduleIn(5, function() self:sendClaude(turns, q, id, attempt + 1) end)
            else
                message(_("Claude is taking too long. Try again in a minute."))
            end
            return
        end
        self.claude_draft = nil
        self:showClaude(turns, q, data.answer or "")
    end)
end

function Aviato:showClaude(turns, q, answer)
    -- Keep the last six turns: enough context, and within the server's limit
    local all = {}
    for i = math.max(1, #turns - 4), #turns do all[#all + 1] = turns[i] end
    all[#all + 1] = { q = q, a = cut(answer, 3900) }
    view("Claude", q .. "\n\n" .. answer, {
        { { _("Follow up"), function() self:askClaude(all) end }, { _("New question"), function() self:askClaude() end } },
        { { _("Save note"), function()
            self:request("POST", "/api/notes", { title = cut(q, 190), body = cut(answer, 9000), source = "Claude" },
                _("Saving"), function() message(_("Saved to notes."), 2) end)
        end }, { _("Close") } },
    })
end

-- ------------------------------------------------------- open the last book
-- Ask AI and Book memory need a book. When the dashboard was opened without one,
-- open the last book and carry on there. The plugin object is rebuilt for the new
-- book, so the waiting tool is kept in this file-level variable.
local waiting

function Aviato:dashboardOpen()
    return self.ui and self.ui.trmnl and self.ui.trmnl.image_widget ~= nil
end

function Aviato:openLastBook(tool, why)
    local path = G_reader_settings:readSetting("lastfile")
    if type(path) ~= "string" or lfs.attributes(path, "mode") ~= "file" or not self.ui.openFile then
        return self:needBook(why)
    end
    logger.info("Aviato: opening the last book for", tool)
    waiting = { tool = tool, path = path, at = os.time() }
    -- Close the dashboard the way a hold does, so it does not return over the book.
    if self:dashboardOpen() then self.ui.trmnl.image_widget.onGestureClose() end
    self.ui:openFile(path)
end

function Aviato:resumeTool()
    local w = waiting
    waiting = nil
    -- Skip if another book was opened, or this one took unreasonably long.
    if not w or not self.ui.document or self.ui.document.file ~= w.path or os.time() - w.at > 60 then return end
    -- A moment for KOReader to draw the page, so its text can be read.
    UIManager:scheduleIn(1, function()
        if self.ready then self:dashboard(w.tool) end
    end)
end

-- ------------------------------------------------------------- book memory
-- The first screen works offline. Only a deliberate tap sends earlier pages.
function Aviato:welcome(page)
    local p, snippet = Companion.preview(self.ui, Passages, page)
    if not snippet then return end
    local info = self:bookInfo()
    local detail = _("Page ") .. page .. (info.percent and "   ·   " .. info.percent .. "%" or "")
    local body = info.title .. "\n" .. detail .. "\n\n" .. _("From page ") .. p .. "\n" .. snippet
    view(_("Welcome back"), body, {
        { { _("Continue reading") }, { _("Recap"), function() self:memory("") end } },
        { { _("People"), function() self:people() end }, { _("Ask about this book"), function() self:askMemory() end } },
    })
end

function Aviato:people()
    self:memory("Which people appear in these pages and how are they connected? Choose lines that show their relationships.")
end

function Aviato:library()
    choose(_("Ask my library"), {
        { _("My highlights only"), function() self:libraryQuestion("highlights") end },
        { _("All books · includes unread pages"), function() self:libraryQuestion("all") end },
        { _("Close") },
    })
end

function Aviato:libraryQuestion(scope)
    local dialog
    dialog = InputDialog:new{
        title = scope == "all" and _("All books · may contain spoilers") or _("My highlights"),
        input_hint = _("What helps a startup find customers?"),
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Ask"), is_enter_default = true, callback = function()
                local q = cut((dialog:getInputText() or ""):gsub("^%s+", ""):gsub("%s+$", ""), 470)
                if #q < 2 then return end
                UIManager:close(dialog)
                local body = { scope=scope, question=q,
                    highlights=Companion.highlights(self.ui, ReadHistory, q, Daily.isDaily) }
                self:request("POST", "/api/koreader/library", body, _("Searching your library"), function(data)
                    self:libraryAnswer(scope, q, data)
                end)
            end },
        } },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Aviato:libraryAnswer(scope, question, data)
    local title = scope == "all" and _("My library") or _("My highlights")
    local row = { { _("Ask again"), function() self:libraryQuestion(scope) end }, { _("Close") } }
    if data.sources and #data.sources > 0 then
        table.insert(row, 1, { _("Sources") .. " (" .. #data.sources .. ")", function()
            view(_("Original passages"), Companion.sources(data.sources), { {
                { _("Back to answer"), function() self:libraryAnswer(scope, question, data) end },
                { _("Close") },
            } })
        end })
    end
    view(title, question .. "\n\n" .. (data.answer or ""), {row})
end

function Aviato:bookMemory()
    if not self.ui.document then
        return self:openLastBook("reader_memory", _("Book memory works on the book you are reading."))
    end
    choose(_("Book memory · earlier pages only"), {
        { _("Recap earlier pages"), function() self:memory("") end },
        { _("People and relationships"), function() self:people() end },
        { _("Key ideas so far"), function() self:memory("Which passages explain the main ideas and concepts?") end },
        { _("Ask about a chapter, page or name"), function() self:askMemory() end },
        { _("Close") },
    })
end

function Aviato:askMemory()
    local dialog
    dialog = InputDialog:new{
        title = _("Book memory"),
        input_hint = _("What happened in chapter 2?"),
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Ask"), is_enter_default = true, callback = function()
                local q = dialog:getInputText() or ""
                if not q:find("%S") then return end
                UIManager:close(dialog)
                self:memory(cut(q, 480))
            end },
        } },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Aviato:memory(question)
    local page = Passages.describe(self.ui).page
    local previous = Passages.previous(self.ui, question)
    if previous == "" or page <= 1 then
        return message(_("No earlier text found for this request. Try a page number, or a book with selectable text."))
    end
    self:request("POST", "/api/koreader/memory", { previous = previous, page = page, question = question },
        _("Finding earlier passages"), function(data)
            view(_("Book memory · before page ") .. page, data.text or "", { {
                { _("Ask another question"), function() self:askMemory() end },
                { self:dashboardOpen() and _("Close") or _("Back to book") },
            } })
        end)
end

-- -------------------------------------------------------- the aviato daily
-- Same edition the browser shows. mode: "5", "15" or "deep".
-- mode is "5", "15" or "deep". Without one, the length chosen last time is used.
function Aviato:paper(mode)
    mode = mode or G_reader_settings:readSetting("aviato_daily_length") or "15"
    G_reader_settings:saveSetting("aviato_daily_length", mode)
    local path = Daily.today(mode)
    if path then return self:openPaper(path) end
    self:request("GET", "/api/daily/book?mode=" .. mode, nil, _("Opening The Aviato Daily"), function(data)
        local file, err = Daily.save(data)
        if not file then return message(_(err)) end
        self:openPaper(file)
    end)
end

function Aviato:openPaper(path)
    logger.info("Aviato: opening the Daily")
    -- Close the dashboard the way a hold does, so it does not return over the paper.
    if self:dashboardOpen() then self.ui.trmnl.image_widget.onGestureClose() end
    -- Next tick: opening a book closes the current one, and this plugin with it.
    UIManager:nextTick(function()
        if not self.ui.document then return self.ui:openFile(path) end
        if self.ui.document.file ~= path then self.ui:switchDocument(path) end
    end)
end

-- Turning past the last page of the paper. Replaces KOReader's own end-of-book
-- box, whose choices (delete, mark as finished) make no sense for a newspaper.
function Aviato:endOfPaper()
    local path = self.ui.document.file
    local rows = {}
    local book = ReadHistory:getPreviousFile(path)
    if book then
        local name = book:match("([^/]+)%.%w+$") or book
        name = name:gsub(" %- %x+$", "") -- library files end in " - <16-digit id>"
        rows[#rows + 1] = { _("Back to ") .. cut(name, 60), function() self.ui:switchDocument(book) end }
    end
    if not path:find(" deep%.epub$") then
        rows[#rows + 1] = { _("Read the deep edition"), function() self:paper("deep") end }
    end
    rows[#rows + 1] = { _("Front page"), function() self.ui:handleEvent(Event:new("GoToBeginning")) end }
    rows[#rows + 1] = { _("Sections in the next paper"), function() self:sections() end }
    rows[#rows + 1] = { _("Stay here") }
    choose(_("End of today’s paper"), rows)
end

-- Turn newspaper sections on or off for the next edition (same settings as the browser).
function Aviato:sections()
    self:request("GET", "/api/me", nil, _("Opening sections"), function(data)
        self:showSections(data.prefs and data.prefs.newsSections or {})
    end)
end

function Aviato:showSections(list)
    local rows = {}
    -- Not "_": that name is gettext, used inside the callback below.
    for _i, s in ipairs(list) do
        if type(s) == "table" and s.key and s.title then
            table.insert(rows, { (s.enabled and "✓  " or "     ") .. s.title, function()
                self:request("POST", "/api/koreader/section", { key = s.key, enabled = not s.enabled },
                    _("Saving"), function(d) self:showSections(d.newsSections or list) end)
            end })
        end
    end
    table.insert(rows, { _("Done") })
    choose(_("Sections in the next paper"), rows)
end

-- ------------------------------------------------------ opportunity scout
-- Ideas, jobs and gigs, tools and reads the scout found on the web this morning.
function Aviato:scout()
    self:request("GET", "/api/scout", nil, _("Opening opportunities"), function(data)
        local title = _("Opportunities") .. (data.date and (" · " .. data.date) or "")
        view(title, data.text or "", { { { _("Close") } } })
    end)
end

-- ---------------------------------------------------------- daily revision
-- One card at a time: question, then answer with Again / Hard / Good / Easy.
-- Same FSRS deck as the browser, so a review here counts there too.
function Aviato:revise()
    Outbox.schedule()
    self:request("GET", "/api/revision/due", nil, _("Opening revision"), function(data)
        local cards = data and data.cards or {}
        if #cards == 0 then
            local note = _("No cards due. Well done.") .. "\n\n" ..
                _("Aviato makes new cards overnight from your highlights and the pages you finish.")
            if Outbox.count() > 0 then note = note .. "\n\n" .. _("Waiting to sync: ") .. Outbox.count() end
            return message(note)
        end
        self:showCard(cards, 1)
    end)
end

function Aviato:showCard(cards, i)
    local card = cards[i]
    if not card then return message(_("Revision done for today.")) end
    local title = string.format(_("Card %d of %d"), i, #cards)
    local source = card.source and card.source ~= "" and ("\n\n— " .. card.source) or ""
    local function rate(n)
        return function()
            self:request("POST", "/api/revision/" .. tostring(card.id) .. "/review", { rating = n }, _("Saving review"),
                function() self:showCard(cards, i + 1) end)
        end
    end
    view(title, card.question .. source, { {
        { _("Show answer"), function()
            view(title, card.question .. "\n\n" .. card.answer .. source, {
                { { _("Again"), rate(1) }, { _("Hard"), rate(2) }, { _("Good"), rate(3) }, { _("Easy"), rate(4) } },
                { { _("Close") } },
            })
        end },
        { _("Close") },
    } })
end

-- --------------------------------------------------------------- dashboard
-- Called by trmnl.koplugin when a tool on the dashboard's AI Reader screen is tapped.
function Aviato:dashboard(action, length)
    -- "book: no" here means the dashboard was started without a book behind it.
    logger.info("Aviato: dashboard tool", action, "book:", self.ui and self.ui.document and "yes" or "no")
    if action == "reader_library" then return self:library() end
    if action == "reader_claude" then return self:askClaude() end
    if action == "reader_ask" then return self:askPage() end
    if action == "reader_memory" then return self:bookMemory() end
    if action == "reader_paper" then return self:paper(length) end
    if action == "reader_revision" then return self:revise() end
    if action == "reader_scout" then return self:scout() end
    message(_("This Aviato Reader tool needs a newer plugin."))
end

-- ----------------------------------------------------- automatic flashcards
function Aviato:savePassage(text)
    local saved = Outbox.add(Passages.describe(self.ui), text, true)
    message(saved and _("Queued for revision. Syncs when connected.") or _("Could not save this passage."), 3)
end

function Aviato:onReaderReady()
    self.ready = true
    self.is_paper = Daily.isDaily(self.ui.document and self.ui.document.file)
    if self.is_paper then
        Daily.clean(self.ui.document.file)
        -- Only this open paper's copy is replaced; books keep KOReader's own box.
        if self.ui.status then self.ui.status.onEndOfBook = function() self:endOfPaper() return true end end
    end
    self.last_page = Passages.describe(self.ui).page
    local settings = self.ui.doc_settings
    if not waiting and not self.is_paper and settings and not self.ui.document.is_new
            and G_reader_settings:readSetting("aviato_welcome") ~= false then
        local last = tonumber(settings:readSetting("aviato_last_read")) or 0
        local page, document = self.last_page, self.ui.document
        if page > 1 and os.time() - last >= 1800 then
            UIManager:scheduleIn(1, function()
                if not self.ready or self.ui.document ~= document or self:dashboardOpen() then return end
                local top = UIManager:getTopmostVisibleWidget()
                if top ~= self.ui and top ~= self.ui.dialog then return end
                self:welcome(page)
            end)
        end
    end
    self:resumeTool()
end

function Aviato:onSaveSettings()
    if self.ready and not self.is_paper and self.ui.doc_settings then
        self.ui.doc_settings:saveSetting("aviato_last_read", os.time())
    end
end

-- Turning forward exactly one page means the previous page was read; queue it.
-- Jumps (TOC, search, go-to) are skipped so skimmed pages are never sent.
-- News pages are skipped too: flashcards are for books. Highlights still count.
function Aviato:onPageUpdate()
    if not self.ready or self.is_paper or not automatic() then return end
    local page = Passages.describe(self.ui).page
    local old = self.last_page
    self.last_page = page
    if old and old > 0 and page == old + 1 then
        local text = Passages.finished(self.ui, old, page)
        if text ~= "" then Outbox.add(Passages.describe(self.ui, old), text, false) end
    end
end

Aviato.onPosUpdate = Aviato.onPageUpdate

function Aviato:onAnnotationsModified(items)
    if not self.ready or not automatic() or not items or items.nb_highlights_added ~= 1 then return end
    local item = items[1]
    if item and item.text then
        local text = Passages.selected{ highlight = { selected_text = item } }
        if text ~= "" then Outbox.add(Passages.describe(self.ui), text, true) end
    end
end

function Aviato:onCloseDocument()
    self.ready = false
    if self.is_paper then
        -- The book read before the paper becomes the last book again.
        ReadHistory:removeItemByPath(self.ui.document.file)
        self.is_paper = nil
    end
end

function Aviato:onNetworkConnected() Outbox.schedule(5) end
function Aviato:onResume() Outbox.schedule(8) end

-- -------------------------------------------------------------------- menu
function Aviato:addToMainMenu(menu_items)
    local function length(text, mode)
        return { text = text, radio = true, callback = function() self:paper(mode) end,
            checked_func = function() return (G_reader_settings:readSetting("aviato_daily_length") or "15") == mode end }
    end
    menu_items.aviato_reader = {
        text = _("Aviato Reader"),
        sorting_hint = "tools",
        sub_item_table = {
            { text = _("Ask my library"), callback = function() self:library() end },
            { text = _("Welcome back after 30 minutes"),
              checked_func = function() return G_reader_settings:readSetting("aviato_welcome") ~= false end,
              callback = function()
                  G_reader_settings:saveSetting("aviato_welcome", G_reader_settings:readSetting("aviato_welcome") == false)
              end },
            { text = _("Ask Claude"), callback = function() self:askClaude() end },
            { text = _("Ask AI about this page"), enabled_func = function() return self.ui.document ~= nil end,
              callback = function() self:askPage() end },
            { text = _("Book memory"), enabled_func = function() return self.ui.document ~= nil end,
              callback = function() self:bookMemory() end },
            { text = _("The Aviato Daily"), callback = function() self:paper() end },
            { text = _("Daily: length and sections"), sub_item_table = {
                length(_("5 minutes"), "5"), length(_("15 minutes"), "15"), length(_("Deep edition"), "deep"),
                { text = _("Sections in the next paper"), callback = function() self:sections() end },
            } },
            { text = _("Daily revision"), callback = function() self:revise() end },
            { text = _("Automatic flashcards"), checked_func = automatic, separator = true,
              callback = function()
                local enable = not automatic()
                G_reader_settings:saveSetting("aviato_auto_cards", enable)
                self.last_page = nil
                message(enable and _("Finished pages and new highlights will sync to Aviato for revision.")
                    or _("Automatic collection is off. Passages already queued will still sync."))
              end },
            { text = _("Test connection"), keep_menu_open = true, callback = function()
                self:request("GET", "/api/me", nil, _("Checking"), function(data)
                    message(_("Connected to Aviato as ") .. tostring(data.device or "?") .. " (" .. tostring(Link.mode()) .. ")" ..
                        "\n" .. _("Waiting to sync: ") .. Outbox.count())
                end)
            end },
            { text = _("Direct connection (optional)"), sub_item_table = {
                { text = _("Server address"), keep_menu_open = true, callback = function() self:setUrl() end },
                { text = _("Pair with PIN"), keep_menu_open = true, callback = function() self:pair() end },
            } },
        },
    }
end

function Aviato:setUrl()
    local dialog
    dialog = InputDialog:new{
        title = _("Aviato server address"),
        input = self.settings.url or "http://192.168.1.50:8080",
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Save"), is_enter_default = true, callback = function()
                self.settings.url = dialog:getInputText()
                self:save()
                UIManager:close(dialog)
            end },
        } },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

-- Direct pairing talks to the server address itself, never through the dashboard.
function Aviato:pair()
    local dialog
    dialog = InputDialog:new{
        title = _("6-digit PIN from Aviato admin → Devices"),
        input_type = "number",
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Pair"), is_enter_default = true, callback = function()
                local pin = dialog:getInputText()
                UIManager:close(dialog)
                NetworkMgr:runWhenConnected(function()
                    local _code, data, err = Client.request(self.settings.url, nil, "POST", "/api/pair", { pin = pin, name = "KOReader" })
                    if err then return message(err) end
                    if data and data.token then
                        self.settings.token = data.token
                        self:save()
                        message(_("Paired with Aviato."))
                    end
                end)
            end },
        } },
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

return Aviato
