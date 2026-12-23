-- From aviato-reader run: luajit koreader/tests/test_plugin.lua
-- All widgets, storage, passages, timers and network replies are in-memory fakes,
-- so this checks the plugin's flows (dashboard tools, Hindi/English, revision,
-- memory, capture) without KOReader or a server. Modelled on the dropped
-- kindle-trmnl tests/test_aviato_ui.lua.
local loaded = package.loaded
local shown, cancelled, reply, last, scheduled, later, entered
local mode = "dashboard"
local added, menu = {}, {}
local page, earlier, pagetext = 3, "[Page 2]\nThe bell rang.", "Whole page text."

local function show(_, w)
    assert(not shown, "left an old widget open: " .. tostring(shown and (shown.title or shown.text)))
    shown = w
end
local function close(_, w) assert(shown == w, "closed a widget that is not on top"); shown = nil end
local function new(_, w)
    function w:getInputText() return self.input end
    function w:onShowKeyboard() self.keyboard = true end
    return w
end
local function labels()
    local out = {}
    for _, row in ipairs(shown.buttons or shown.buttons_table) do
        for _, button in ipairs(row) do out[#out + 1] = button.text end
    end
    return table.concat(out, " | ")
end
local function click(label)
    for _, row in ipairs(shown.buttons or shown.buttons_table) do
        for _, button in ipairs(row) do
            if button.text == label then return button.callback() end
        end
    end
    error("No button " .. label .. " in: " .. labels())
end
local function submit(text, button)
    assert(shown.keyboard)
    shown.input = text
    click(button or "Ask")
end
local function dismiss(expected)
    assert(shown and shown.text and shown.text:find(expected, 1, true),
        "Expected message " .. expected .. ", got " .. tostring(shown and shown.text))
    close(nil, shown)
end

local gestures, lastfile = {}, nil
loaded["dispatcher"] = { registerAction = function(_, name, spec) gestures[name] = spec end }
loaded["libs/libkoreader-lfs"] = { attributes = function(path) return path == lastfile and "file" or nil end }
loaded["ui/uimanager"] = { show = show, close = close, scheduleIn = function(_, d, cb) scheduled, later = d, cb end,
    nextTick = function(_, cb) cb() end }
loaded["ui/event"] = { new = function(_, name) return name end }
local forgotten, previous
loaded["readhistory"] = { getPreviousFile = function(_, now) assert(now:find("Daily")); return previous end,
    removeItemByPath = function(_, path) forgotten = path end }
-- The saved papers. The real module is tested in test_dailybook.lua.
local papers, cleaned = {}, nil
loaded["dailybook"] = {
    today = function(m) return papers[m] end,
    save = function(data)
        if not data.epub then return nil, "unreadable paper" end
        papers[data.mode] = "/daily/Aviato Daily " .. data.date .. " " .. data.mode .. ".epub"
        return papers[data.mode]
    end,
    isDaily = function(path) return path ~= nil and path:sub(1, 7) == "/daily/" end,
    clean = function(path) cleaned = path end,
}
loaded["ui/widget/container/widgetcontainer"] = { extend = function(_, t) return t end }
for _, name in ipairs({ "buttondialog", "infomessage", "inputdialog", "textviewer" }) do
    loaded["ui/widget/" .. name] = { new = new }
end
loaded["ui/network/manager"] = { runWhenConnected = function(_, cb) return cb() end, isConnected = function() return true end }
loaded["logger"] = { info = function() end, warn = function() end }
loaded["ui/trapper"] = {
    wrap = function(_, cb) return cb() end,
    dismissableRunInSubprocess = function(_, cb, status)
        assert(status:find("Tap to cancel", 1, true))
        if cancelled then return false end
        return true, cb()
    end,
}
loaded["util"] = { cleanupSelectedText = function(t) return t end }
loaded["gettext"] = function(s) return s end
loaded["client"] = { request = function() error("direct client used while the dashboard bridge is set up") end }
loaded["link"] = {
    mode = function() return mode end,
    request = function(method, path, body)
        last = { method = method, path = path, body = body }
        return reply or { code = 200, data = { answer = "Example answer" } }
    end,
}
loaded["outbox"] = {
    add = function(info, text, highlighted)
        added[#added + 1] = { page = info.page, text = text, highlighted = highlighted }
        return true
    end,
    count = function() return #added end,
    schedule = function(delay) scheduled = delay end,
}
loaded["passages"] = {
    selected = function(ui) return ui.highlight.selected_text.text end,
    previous = function(_, question) entered = question; return earlier end,
    describe = function(_, p) return { page = p or page, book = "b" } end,
    current = function() return pagetext end,
    sentence = function(_, before, word) return before .. " " .. word .. "." end,
    finished = function(_, old, current)
        assert(current == page and old + 1 == current)
        return "Finished page " .. old
    end,
}
G_reader_settings = {
    readSetting = function(self, key) return self[key] end,
    saveSetting = function(self, key, value) self[key] = value end,
}

local plugin = dofile("koreader/aviato.koplugin/main.lua")
local highlight = {
    selected_text = { text = "The boat arrived." },
    addToHighlightDialog = function(self, _, factory) self.button = factory(self) end,
    getSelectedWordContext = function() return "Words before it" end,
    onClose = function() end,
}
plugin.ui = {
    document = { getPageCount = function() return 100 end },
    doc_props = { display_title = "Test book" },
    getCurrentPage = function() return page end,
    highlight = highlight,
    dictionary = { addToDictButtons = function(self, spec) self.button = spec end },
    menu = { registerToMainMenu = function(_, p) p:addToMainMenu(menu) end },
}
plugin:init()
assert(scheduled == 8, "outbox not scheduled at start")
local options = {}
for _, item in ipairs(menu.aviato_reader.sub_item_table) do options[item.text] = item end

-- Highlight menu: Hindi answer with an English button beside it, and back.
assert(highlight.button.text == "Ask Aviato")
highlight.button.callback()
click("सरल हिंदी में समझाएँ")
assert(last.path == "/api/ask" and last.body.action == "explain_hindi")
assert(last.body.text == "The boat arrived." and last.body.before == "Words before it" and last.body.title == "Test book")
assert(last.body.percent == 3 and shown.lang == "hi" and shown.title:find("हिंदी", 1, true))
assert(last.body.suggest == true and last.body.detail == "short" and last.body.history == nil)
click("English")
assert(last.body.action == "explain_simple" and not shown.lang)
click("हिंदी")
assert(last.body.action == "explain_hindi")
click("Save…")
click("Back to answer")
assert(shown.text == "Example answer") -- looking at Save does not lose the answer
click("Save…")
click("Save flashcard")
assert(last.path == "/api/cards" and last.body.answer == "Example answer")
dismiss("Saved as a flashcard")

-- Simpler and Go deeper re-ask the same passage; each hides itself once used.
highlight.button.callback()
click("Explain simply")
click("Simpler")
assert(last.body.detail == "simple" and last.body.action == "explain_simple" and last.body.text == "The boat arrived.")
assert(not labels():find("Simpler", 1, true))
click("Go deeper")
assert(last.body.detail == "long" and not labels():find("Go deeper", 1, true) and labels():find("Simpler", 1, true))
click("Back to book")
highlight.button.callback()
click("Define difficult words")
assert(not labels():find("Simpler", 1, true) and not labels():find("Go deeper", 1, true))
click("Back to book")

-- Suggested questions: one tap asks, with the earlier answer as context.
reply = { code = 200, data = { answer = "It reached land.", suggestions = { "Where did it land?", 7, "", "Who was on it?" } } }
highlight.button.callback()
click("Explain simply")
assert(labels():find("Where did it land?", 1, true) and labels():find("Who was on it?", 1, true))
click("Where did it land?")
assert(last.body.action == "custom" and last.body.question == "Where did it land?" and last.body.text == "The boat arrived.")
assert(#last.body.history == 1 and last.body.history[1].q == "Explain simply" and last.body.history[1].a == "It reached land.")
for _ = 1, 4 do click("Who was on it?") end
assert(#last.body.history == 3) -- only the last three answers travel along
-- Typing a follow-up; Cancel goes back to the answer.
click("Ask…")
assert(shown.title == "Ask a follow-up")
click("Cancel")
assert(shown.text == "It reached land.")
click("Ask…")
submit("And why?")
assert(last.body.question == "And why?" and last.body.history[3].q == "Who was on it?")
click("Back to book")
reply = nil

-- Dictionary popup: the held word explained in its own sentence.
local word_button = plugin.ui.dictionary.button
local closed = 0
local popup = { highlight = { selected_text = { text = "arrived" },
    getSelectedWordContext = function() assert(closed == 0, "read the words before closing"); return "The boat" end },
    onClose = function() closed = closed + 1 end }
assert(word_button.text == "Explain here" and word_button.show_func(popup))
assert(not word_button.show_func({}) and not word_button.show_func({ is_wiki = true, highlight = popup.highlight }))
word_button.callback(popup)
assert(closed == 1 and last.body.action == "custom" and last.body.text == "The boat arrived." and last.body.before == "The boat")
assert(last.body.question == "What does “arrived” mean in this sentence?")
click("Save…")
click("Save flashcard")
assert(last.body.question == "What does “arrived” mean in: The boat arrived.")
dismiss("Saved as a flashcard")

-- Slow model: 202, a message, then the same request again from the timer.
reply = { code = 202, data = { pending = true } }
highlight.button.callback()
click("Explain simply")
dismiss("Still thinking")
assert(scheduled == 10 and later)
reply = nil
later()
assert(last.body.action == "explain_simple" and shown.text == "Example answer")
click("Back to book")
assert(not shown)
highlight.button.callback()
click("Save for revision")
dismiss("Queued")
assert(added[1].highlighted and added[1].text == "The boat arrived.")

-- Dashboard: The Aviato Daily opens as a book, over the book being read.
local novel, opened_book = plugin.ui.document, nil
novel.file = "/books/A Novel - 15d228d9f6b10289.epub"
plugin.ui.switchDocument = function(_, path) opened_book = path end
local closed_first
plugin.ui.trmnl = { image_widget = { onGestureClose = function() assert(not opened_book); closed_first = true end } }
reply = { code = 200, data = { date = "2026-12-23", mode = "15", epub = "x" } }
plugin:dashboard("reader_paper")
assert(last.method == "GET" and last.path == "/api/daily/book?mode=15")
assert(closed_first and opened_book == "/daily/Aviato Daily 2026-12-23 15.epub" and not shown)
plugin.ui.trmnl = nil
-- A second tap opens the saved copy: nothing is asked from Aviato.
last, opened_book = nil, nil
plugin:dashboard("reader_paper")
assert(not last and opened_book == papers["15"])
-- The 5 / 15 / Deep buttons on the dashboard; the choice is remembered.
reply.data.mode = "deep"
plugin:dashboard("reader_paper", "deep")
assert(last.path == "/api/daily/book?mode=deep" and opened_book == papers.deep)
opened_book = nil
plugin:dashboard("reader_paper")
assert(opened_book == papers.deep)
plugin:paper("15")
-- A broken download says so and opens nothing.
papers["5"], opened_book, reply = nil, nil, { code = 200, data = { date = "2026-12-23", mode = "5" } }
plugin:paper("5")
dismiss("unreadable paper")
assert(not opened_book)
plugin:paper("15")
-- With no book open it goes through the file browser instead.
plugin.ui.document, opened_book = nil, nil
plugin.ui.openFile = function(_, path) opened_book = "file:" .. path end
plugin:paper()
assert(opened_book == "file:" .. papers["15"])
plugin.ui.openFile = nil

-- Inside the paper: no flashcards from news pages, highlights still count, own end box.
local before_news = #added
plugin.ui.document = { file = papers["15"], getPageCount = function() return 20 end }
plugin.ui.status = {}
plugin:onReaderReady()
assert(cleaned == papers["15"])
page = page + 1
plugin:onPageUpdate()
assert(#added == before_news)
plugin:onAnnotationsModified({ { text = "News worth keeping." }, nb_highlights_added = 1 })
assert(#added == before_news + 1 and added[#added].highlighted)
added[#added] = nil
opened_book, previous = nil, novel.file
assert(plugin.ui.status.onEndOfBook() == true and shown.title == "End of today’s paper")
click("Back to A Novel")
assert(opened_book == novel.file)
previous = nil
plugin.ui.status.onEndOfBook()
assert(not labels():find("Back to", 1, true))
click("Read the deep edition")
assert(opened_book == papers.deep)
plugin:paper("15")
local event
plugin.ui.handleEvent = function(_, e) event = e end
plugin.ui.status.onEndOfBook()
click("Front page")
assert(event == "GoToBeginning")
reply = { code = 200, data = { prefs = { newsSections = {
    { key = "india", title = "India", enabled = true }, { key = "ai", title = "AI", enabled = false } } } } }
plugin.ui.status.onEndOfBook()
click("Sections in the next paper")
assert(last.path == "/api/me")
reply = { code = 200, data = { newsSections = {
    { key = "india", title = "India", enabled = true }, { key = "ai", title = "AI", enabled = true } } } }
click("     AI")
assert(last.path == "/api/koreader/section" and last.body.key == "ai" and last.body.enabled == true)
click("✓  AI")
click("Done")
assert(not shown and not forgotten)
-- Closing the paper takes it out of the history. Closing a book does not.
plugin:onCloseDocument()
assert(forgotten == papers["15"])
forgotten = nil
plugin.ui.document, plugin.ui.status = novel, {}
plugin:onReaderReady()
assert(not plugin.ui.status.onEndOfBook)
plugin:onCloseDocument()
assert(not forgotten)
papers = {}
-- The same choices in the Tools menu.
local daily_menu = options["Daily: length and sections"].sub_item_table
assert(daily_menu[2].text == "15 minutes" and daily_menu[2].checked_func() and not daily_menu[3].checked_func())
page = 3

-- Dashboard: daily revision with FSRS ratings.
reply = { code = 200, data = { cards = {
    { id = 12, question = "What arrived?", answer = "A boat", source = "Test book" },
    { id = 14, question = "Who rang?", answer = "The bell" } } } }
plugin:dashboard("reader_revision")
assert(last.path == "/api/revision/due" and shown.text:find("What arrived?") and not shown.text:find("A boat"))
click("Show answer")
assert(shown.text:find("A boat"))
reply = { code = 200, data = { ok = true } }
click("Good")
assert(last.path == "/api/revision/12/review" and last.body.rating == 3 and shown.text:find("Who rang?"))
click("Show answer")
click("Again")
assert(last.path == "/api/revision/14/review" and last.body.rating == 1)
dismiss("Revision done")
reply = { code = 200, data = { cards = {} } }
plugin:dashboard("reader_revision")
dismiss("No cards due")

-- Dashboard: book memory sends only earlier pages and the current page number.
page = 8
reply = { code = 200, data = { text = "From earlier pages\n\nPage 2\nThe bell rang." } }
plugin:dashboard("reader_memory")
click("Recap earlier pages")
assert(last.path == "/api/koreader/memory" and last.body.previous == earlier and last.body.page == 8 and last.body.question == "")
assert(shown.title == "Book memory · before page 8")
click("Ask another question")
submit("What happened on page 2?")
assert(entered == "What happened on page 2?" and last.body.question == entered)
click("Back to book")
last, earlier = nil, ""
plugin:dashboard("reader_memory")
click("Recap earlier pages")
dismiss("No earlier text")
assert(not last)

-- Dashboard: Ask AI about the page on screen.
plugin:dashboard("reader_ask")
click("Explain this page simply")
assert(last.path == "/api/ask" and last.body.text == "Whole page text." and last.body.before == nil)
click("Back to book")
-- The corner hold opens the same menu, which also leads to the other tools.
assert(gestures.aviato_ask_page.event == "AviatoAskPage" and gestures.aviato_ask_page.reader)
assert(plugin:onAviatoAskPage() == true and shown.title == "Ask AI about this page")
click("Ask a question about this page")
submit("Who?")
assert(last.body.question == "Who?" and last.body.text == "Whole page text.")
-- With the dashboard behind the answer, the button does not promise the book.
plugin.ui.trmnl = { image_widget = {} }
click("Simpler")
assert(labels():find("Close", 1, true) and not labels():find("Back to book", 1, true))
click("Close")
plugin.ui.trmnl = nil
pagetext = ""
plugin:dashboard("reader_ask")
dismiss("no selectable text")

-- Automatic flashcards: one forward page turn and a new highlight.
plugin:onReaderReady()
page = 9
plugin:onPageUpdate()
assert(#added == 2 and added[2].page == 8 and not added[2].highlighted)
page = 15
plugin:onPosUpdate()
assert(#added == 2)
plugin:onAnnotationsModified({ { text = "A memorable sentence." }, nb_highlights_added = 1 })
assert(#added == 3 and added[3].highlighted)
local toggle = options["Automatic flashcards"]
toggle.callback()
dismiss("off")
page = 16
plugin:onPageUpdate()
assert(#added == 3 and not toggle.checked_func())

-- Ask Claude: typed question, slow answer, follow-up, note, failed question kept.
reply = { code = 202, data = { pending = true } }
plugin:dashboard("reader_claude")
submit("   ")
assert(shown.title == "Ask Claude") -- blank question keeps the box open
submit("Why is the sky blue?")
dismiss("still working")
local first = last.body
assert(last.path == "/api/claude" and first.question == "Why is the sky blue?" and first.history == nil)
assert(#first.id >= 6 and first.id:match("^[%d-]+$"))
reply = { code = 200, data = { answer = "Scattering." } }
later()
assert(last.body.id == first.id and shown.text == "Why is the sky blue?\n\nScattering.")
click("Save note")
assert(last.path == "/api/notes" and last.body.title == "Why is the sky blue?" and last.body.body == "Scattering.")
dismiss("Saved to notes")
plugin:showClaude({}, "Why is the sky blue?", "Scattering.")
click("Follow up")
assert(shown.title == "Follow-up for Claude" and shown.input == "")
reply = { err = "Offline" }
submit("And why not violet?")
dismiss("Offline")
assert(#last.body.history == 1 and last.body.history[1].a == "Scattering.")
options["Ask Claude"].callback()
assert(shown.input == "And why not violet?")
reply = { code = 200, data = { answer = "Our eyes see blue better." } }
submit("And why not violet?")
click("Close")
local long = {}
for i = 1, 6 do long[i] = { q = "q" .. i, a = "a" .. i } end
plugin:showClaude(long, "q7", "a7")
click("Follow up")
submit("q8")
assert(#last.body.history == 6 and last.body.history[1].q == "q2" and last.body.history[6].q == "q7")
click("New question")
click("Cancel")
reply = nil

-- Errors, cancel, unknown tools, no book, not set up.
reply = { err = "Offline" }
plugin:dashboard("reader_paper")
dismiss("Offline")
last, cancelled = nil, true
plugin:dashboard("reader_paper")
assert(not shown and not last)
cancelled = false
plugin:dashboard("reader_future")
dismiss("newer plugin")
plugin:onCloseDocument()
local book = plugin.ui.document
plugin.ui.document = nil
plugin:dashboard("reader_ask")
dismiss("Open a book")
plugin:dashboard("reader_memory")
dismiss("Open a book")
assert(not options["Book memory"].enabled_func())

-- No book open, but there is a last one: open it, then carry on with the tool.
pagetext, reply = "Whole page text.", nil
local opened, dashboard_closed
local function openLast(tool)
    plugin.ui.document, opened, dashboard_closed, later = nil, nil, false, nil
    plugin.ui.trmnl = { image_widget = { onGestureClose = function()
        assert(not opened, "close the dashboard before opening the book"); dashboard_closed = true end } }
    plugin.ui.openFile = function(_, path) opened = path end
    plugin:dashboard(tool)
    plugin.ui.trmnl = nil
end
G_reader_settings.lastfile = "/books/gone.epub"
openLast("reader_ask")
dismiss("Open a book") -- the last book was deleted
assert(not opened and not dashboard_closed)
G_reader_settings.lastfile, lastfile = "/books/one.epub", "/books/one.epub"
openLast("reader_ask")
assert(opened == "/books/one.epub" and dashboard_closed and not shown)
book.file, plugin.ui.document = "/books/one.epub", book
plugin:onReaderReady()
assert(scheduled == 1)
later()
assert(shown.title == "Ask AI about this page")
click("Book memory: earlier pages")
click("Close")
later = nil
plugin:onReaderReady()
assert(not later) -- happens once, not on every book opened later
openLast("reader_memory")
book.file, plugin.ui.document = "/books/other.epub", book
plugin:onReaderReady()
assert(not later) -- a different book was opened instead
plugin:onCloseDocument()
mode = nil
plugin:dashboard("reader_paper")
dismiss("not set up")
print("PASS: dashboard tools, the Daily as a book, corner hold, word button, follow-ups, last book, Ask Claude, Hindi/English toggle, 202 retry, sections, revision, memory, capture, errors")

-- Current layout only. The welcome card makes no network call until requested.
mode, page, earlier, last = "dashboard", 8, "[Page 7]\nMira placed the folded letter in a red box.", nil
plugin.ui.document = book
local settings = { readSetting=G_reader_settings.readSetting, saveSetting=G_reader_settings.saveSetting }
plugin.ui.doc_settings = settings
loaded["ui/uimanager"].getTopmostVisibleWidget = function() return plugin.ui end
plugin:onReaderReady()
later()
assert(shown.title == "Welcome back" and shown.text:find("red box") and not last)
click("People")
assert(last.path == "/api/koreader/memory" and last.body.question:find("relationships"))
click("Back to book")
plugin:onSaveSettings()
plugin:onCloseDocument()
later = nil
plugin:onReaderReady()
assert(not later and settings.aviato_last_read)
settings.aviato_last_read = os.time() - 1900
plugin:onReaderReady()
page = 9
later()
assert(not shown, "never interrupt a reader who has turned the page")
page = 8
earlier = "[Page 9]\nThis page is still in the future."
plugin:welcome(page)
assert(not shown)
options["Welcome back after 30 minutes"].callback()
later = nil
plugin:onReaderReady()
assert(not later)
options["Welcome back after 30 minutes"].callback()

plugin.ui.annotation = {annotations={
    {pos0="a",pos1="b",text="Pricing reflects scarcity.",pageno=5},
    {pos0="c",pos1="d",text="Private unrelated words.",pageno=6},
    {text="Pricing bookmark"},
}}
reply = { code=200, data={answer="Prices change. [1]",sources={{title="Test",location="p. 5",text="Pricing reflects scarcity."}}} }
plugin:dashboard("reader_library")
click("My highlights only")
submit("Pricing?")
assert(last.path == "/api/koreader/library" and last.body.scope=="highlights")
assert(#last.body.highlights==1 and last.body.highlights[1].page==5)
click("Sources (1)")
assert(shown.text:find("Pricing reflects"))
click("Back to answer")
assert(shown.text:find("Prices change"))
click("Close")
plugin.ui.document=nil
options["Ask my library"].callback()
click("All books · includes unread pages")
submit("Customers?")
assert(last.body.scope=="all" and last.body.highlights==nil)
click("Close")
print("PASS: welcome, current cutoff, dismiss, people, highlights, scope selection and source round trip")
