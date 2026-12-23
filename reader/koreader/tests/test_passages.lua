-- Run from aviato-reader with luajit koreader/tests/test_passages.lua.
-- Copied from kindle-trmnl/tests (the passages module was ported unchanged).
local M = dofile("koreader/aviato.koplugin/passages.lua")
local current = 42
local history = {}
local doc = {
    file = "/private/path/example.epub",
    getPageCount = function() return 90 end,
    getPageFlow = function() return 0 end,
    getPageXPointer = function(_, p) assert(p <= current); return tostring(p) end,
    getPageFromXPointer = function(_, xp) return tonumber(xp) end,
    compareXPointers = function(_, a, b) return tonumber(a) < tonumber(b) and 1 or -1 end,
    getPrevVisibleChar = function(_, xp) return tostring(tonumber(xp) - 1) end,
    getTextFromXPointers = function(_, a, b, draw)
        local p = tonumber(a)
        history[#history + 1] = p
        assert(p < current and tonumber(b) == p + 1 and draw == false)
        return "Prior text\nfrom " .. p
    end,
}
local id = string.rep("ab", 16)
local ui = {
    rolling = {}, view = {}, document = doc,
    getCurrentPage = function() return current end,
    doc_props = {display_title = "Test title"},
    doc_settings = {readSetting = function(_, key) assert(key == "partial_md5_checksum"); return id end},
    toc = {
        fillToc = function() end,
        toc = {
            {page = 1, title = "Contents"},
            {page = 2, title = "Chapter 1"},
            {page = 5, title = "Chapter 2"},
            {page = 21, title = "Chapter 3"},
            {page = 40, title = "Chapter 4"},
            {page = 42, title = "Chapter 5 The next scene"},
            {page = 50, title = "Chapter 6 The ending"},
        },
        getTocTitleByPage = function(self, p)
            local title
            for _, item in ipairs(self.toc) do
                if item.page <= p then title = item.title end
            end
            return title
        end,
    },
}
local info = M.describe(ui, 41)
assert(info.title == "Test title" and info.book == id and info.page == 41 and info.chapter == "Chapter 4")
assert(M.describe(ui).page == 42 and M.describe(ui, 69).page == 0)
assert(M.finished(ui, 41, 42) == "Prior text from 41")
assert(M.finished(ui, 42, 43) == "" and M.finished(ui, 40, 42) == "")
assert(M.finished(ui, 43, 42) == "" and M.finished(ui, nil, 42) == "")
assert(M.selected(ui) == "")
ui.highlight = {selected_text = {text = "  A paragraph.\nSecond sentence.  "}}
assert(M.selected(ui) == "A paragraph. Second sentence." and M.finished(ui, 41, 42) == "")
ui.highlight.selected_text.text = ("क"):rep(2000)
assert(M.selected(ui) == ("क"):rep(1499) .. "…")
ui.highlight = nil
local memory = M.previous(ui)
assert(memory:find("[Page 41]\nChapter 4 — Prior text from 41", 1, true))
assert(memory:find("[Page 21]", 1, true) and not memory:find("The next scene") and not memory:find("ending"))
assert(not memory:find("42") and #history <= 13)
assert(M.previous(ui, "Explain chapter 1") == "[Page 2]\nChapter 1 — Prior text from 2\n\n"
    .. "[Page 3]\nChapter 1 — Prior text from 3\n\n[Page 4]\nChapter 1 — Prior text from 4")
assert(M.previous(ui, "What about Chapter 5?") == "" and M.previous(ui, "Page 43?") == "")
assert(M.previous(ui, "What about page 1?") == "")
assert(M.previous(ui, "page 12") == "[Page 12]\nChapter 2 — Prior text from 12")
ui.toc.getTocIndexByPage = function() return 6 end
assert(M.previous(ui, "page 12") == "[Page 12]\nPrior text from 12")
ui.toc.toc[6] = {page = 12, orig_page = 54, title = "A corrected future entry"}
assert(M.previous(ui, "page 12") == "[Page 12]\nPrior text from 12")
ui.toc.getTocIndexByPage = function() return 3 end
assert(M.previous(ui, "page 12") == "[Page 12]\nChapter 2 — Prior text from 12")
ui.rolling.rendering_state = "pending"
assert(M.previous(ui) == "")
ui.rolling.rendering_state = nil
doc.getPageFromXPointer = function(_, xp) return tonumber(xp) + 1 end
assert(M.previous(ui) == "" and M.finished(ui, 41, 42) == "")
current = 1
assert(M.previous(ui) == "" and M.previous(nil) == "")
assert(M.describe(nil).page == 0 and M.selected(nil) == "")

ui.rolling, ui.toc = nil, nil
current = 22
ui.paging = {getTopPage = function() return 20 end}
ui.view = {page_scroll = true, page_states = {{page = 20}, {page = 21}, {page = 22}}}
doc.getPageTextBoxes = function(_, page)
    assert(page < 20)
    return {{{word = "A"}, {word = "PDF"}}, {{word = "text"}, {word = "layer."}}}
end
assert(M.describe(ui).page == 20)
assert(M.finished(ui, 19, 20) == "A PDF text layer." and M.finished(ui, 21, 22) == "")
assert(M.previous(ui, "page 19") == "[Page 19]\nA PDF text layer.")
assert(M.previous(ui, "page 20") == "")
doc.getPageTextBoxes = function() return {{{word = "Table of contents\nChapter 99 the ending"}}} end
assert(M.previous(ui) == "")
doc.getPageTextBoxes = function() return {{{word = ("क"):rep(2000)}}} end
local all = M.previous(ui)
assert(#all <= 14000 and #all > 13500 and all:sub(-3) == "…")
assert(M.finished(ui, 19, 20) == ("क"):rep(932) .. "…")
doc.getPageTextBoxes = function() return {} end
assert(M.previous(ui) == "")
doc.getPageTextBoxes = function() error("document closed") end
assert(M.previous(ui) == "" and M.finished(ui, 19, 20) == "")
ui.view.page_states = {}
assert(M.describe(ui).page == 0)

-- M.current reads only the page on screen, for the dashboard's "Ask AI about this page".
local cur = {
    rolling = {}, view = {},
    getCurrentPage = function() return 5 end,
    document = {
        getPageCount = function() return 9 end,
        getPageFlow = function() return 0 end,
        getPageXPointer = function(_, p) return tostring(p) end,
        getPageFromXPointer = function(_, xp) return tonumber(xp) end,
        compareXPointers = function(_, a, b) return tonumber(a) < tonumber(b) and 1 or -1 end,
        getPrevVisibleChar = function(_, xp) return tostring(tonumber(xp) - 1) end,
        getTextFromXPointers = function(_, a, b) assert(a == "5" and b == "6"); return "This\npage." end,
    },
}
assert(M.current(cur) == "This page." and M.current(nil) == "" and M.current({}) == "")
cur.rolling.rendering_state = "pending"
assert(M.current(cur) == "")

-- M.sentence: the held word's own sentence, never past the end of the page.
cur.rolling.rendering_state = nil
local onpage = "Asha woke early. The boat arrived at dawn. Nobody rang the bell and"
cur.document.getTextFromXPointers = function() return onpage end
assert(M.sentence(cur, "Asha woke early. The boat", "arrived") == "The boat arrived at dawn.")
assert(M.sentence(cur, "at dawn. Nobody rang the", "bell") == "Nobody rang the bell and") -- runs on to the next page: cut here
assert(M.sentence(cur, "Words from the page before", "Asha") == "Words from the page before Asha") -- starts on an earlier page
assert(M.sentence(cur, nil, "Asha") == "Asha woke early.")
assert(M.sentence(cur, "She said “Stop!” Then the", "boat") == "Then the boat")
onpage = "वह घर गई। मीरा ने पत्र लिखा। फिर सो गई।"
assert(M.sentence(cur, "वह घर गई। मीरा ने", "पत्र") == "मीरा ने पत्र लिखा।")
onpage = ("far "):rep(60) .. "away the boat arrived late."
assert(M.sentence(cur, ("far "):rep(60) .. "away the boat", "arrived"):sub(-27) == "away the boat arrived late.")
cur.rolling.rendering_state = "pending"
assert(M.sentence(cur, "The boat", "arrived") == "The boat arrived") -- page not readable yet

print("PASS: page boundaries, chapter lookup, text-layer PDFs, UTF-8 limits and single forward turns, current page")
