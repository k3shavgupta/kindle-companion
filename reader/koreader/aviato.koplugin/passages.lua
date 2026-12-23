-- Read only the open document. No navigation, saved progress or server-side edition.
-- Ported from the dropped kindle-trmnl aviatoreader.koplugin (same logic), plus
-- M.current() so the dashboard's Ask AI can explain the page being read.
local M = {}

local function clean(s, limit)
    if type(s) ~= "string" then return "" end
    s = s:gsub("[%c%s]+", " "):gsub("^ ", ""):gsub(" $", "")
    if #s <= limit then return s end
    -- The wire limits are bytes. Never split a Hindi or other multibyte character.
    local pos = limit - 2
    while pos > 1 and s:byte(pos) >= 128 and s:byte(pos) < 192 do pos = pos - 1 end
    return s:sub(1, pos - 1) .. "…"
end

local function validPage(p)
    return type(p) == "number" and p > 0 and p % 1 == 0
end

local function position(ui)
    local doc = ui.document
    if not doc or doc.is_open == false then return 0 end
    local p
    if ui.paging and ui.view and ui.view.page_scroll then
        -- ReaderPaging.current_page can refer to the bottom of the viewport.
        if not (ui.view.page_states and ui.view.page_states[1]) then return 0 end
        p = ui.paging:getTopPage()
    else
        if ui.rolling and (ui.rolling.rendering_state or doc.been_rendered == false) then return 0 end
        p = ui:getCurrentPage()
    end
    if not validPage(p) or p > doc:getPageCount() then return 0 end
    if doc.getPageFlow and doc:getPageFlow(p) ~= 0 then return 0 end
    return p
end

local function chapter(ui, p)
    if not ui.toc or not validPage(p) then return "" end
    local ok, title = pcall(function()
        local toc = ui.toc
        if toc.getTocIndexByPage then
            local i = toc:getTocIndexByPage(p, toc.toc_chapter_title_bind_to_ticks)
            local entry = i and toc.toc[i]
            -- KOReader may repair malformed TOCs by moving a later entry back.
            if entry and validPage(entry.page) and entry.page <= p and not entry.orig_page then
                return entry.title
            end
        else
            return toc:getTocTitleByPage(p)
        end
    end)
    return ok and clean(title, 140) or ""
end

function M.describe(ui, page)
    local info = {book = "", title = "", page = 0, chapter = ""}
    if not (ui and ui.document) then return info end
    local path = ui.document.file or ""
    local props = ui.doc_props or {}
    info.title = clean(props.display_title or props.title or path:match("[^/]+$"), 240)
    local id = ui.doc_settings and ui.doc_settings:readSetting("partial_md5_checksum")
    if type(id) == "string" and #id == 32 and id:match("^%x+$") then
        info.book = id
    elseif path ~= "" then
        -- A first open can precede KOReader persisting its content ID.
        local ok, hash = pcall(require, "ffi/sha2")
        if ok then info.book = hash.sha256(path):sub(1, 32) end
    end
    local ok, current = pcall(position, ui)
    if ok and current > 0 and (page == nil or (validPage(page) and page <= current)) then
        info.page = page or current
        info.chapter = chapter(ui, info.page)
    end
    return info
end

function M.selected(ui)
    local selection = ui and ui.highlight and ui.highlight.selected_text
    return clean(selection and selection.text, 4500)
end

local function pageText(ui, p, limit)
    local doc = ui.document
    if doc.getPageFlow and doc:getPageFlow(p) ~= 0 then return "" end
    if ui.rolling then
        -- CRengine selects the half-open range [start, next start). Position
        -- checks reject stale layout data, reversed boundaries and empty pages.
        local a, b = doc:getPageXPointer(p), doc:getPageXPointer(p + 1)
        if not a or not b or a == "" or b == "" or doc:compareXPointers(a, b) ~= 1
                or doc:getPageFromXPointer(a) ~= p or doc:getPageFromXPointer(b) ~= p + 1 then return "" end
        local last = doc:getPrevVisibleChar(b)
        if not last or doc:getPageFromXPointer(last) ~= p then return "" end
        return clean(doc:getTextFromXPointers(a, b, false), limit)
    elseif ui.paging then
        -- Native PDF/DjVu text boxes. Do not change page reflow or trigger OCR.
        local words, bytes = {}, 0
        for _, line in ipairs(doc:getPageTextBoxes(p) or {}) do
            for _, box in ipairs(line) do
                if box.word then
                    words[#words + 1] = box.word
                    bytes = bytes + #box.word + 1
                    if bytes > limit then return clean(table.concat(words, " "), limit) end
                end
            end
        end
        return clean(table.concat(words, " "), limit)
    end
    return ""
end

function M.finished(ui, old_page, new_page)
    if not validPage(old_page) or new_page ~= old_page + 1 then return "" end
    local ok, result = pcall(function()
        if position(ui) ~= new_page or (ui.highlight and ui.highlight.selected_text) then return "" end
        return pageText(ui, old_page, 2800)
    end)
    return ok and result or ""
end

-- Sample earlier chapter openings, middles and endings as well as recent pages.
-- Explicit "chapter 3" or "page 8" questions can reach further back.
local function candidates(ui, cutoff, question)
    local pages, seen = {}, {}
    local function add(p)
        if validPage(p) and p < cutoff and not seen[p] and #pages < 12 then
            pages[#pages + 1], seen[p] = p, true
        end
    end
    local function sample(first, last)
        add(first)
        add(last)
        add(math.floor((first + last) / 2))
    end
    local q = type(question) == "string" and question:lower() or ""
    local requested = tonumber(q:match("%f[%a]page%s+(%d+)") or q:match("पृष्ठ%s+(%d+)"))
    if requested then
        add(requested)
        return pages
    end
    local number = tonumber(q:match("%f[%a]chapter%s+(%d+)") or q:match("अध्याय%s+(%d+)"))
    local starts = {}
    if ui.toc and pcall(ui.toc.fillToc, ui.toc) then
        for _, entry in ipairs(ui.toc.toc or {}) do
            if validPage(entry.page) and entry.page >= cutoff then break end
            if validPage(entry.page) and not entry.orig_page then
                local title = clean(entry.title, 140):lower()
                local n = tonumber(title:match("^chapter%s+(%d+)") or title:match("^अध्याय%s+(%d+)")
                    or title:match("^(%d+)%f[%D]"))
                starts[#starts + 1] = {p = entry.page, number = n, depth = entry.depth or 1}
            end
        end
    end
    if number and #starts > 0 then
        for i, entry in ipairs(starts) do
            if entry.number == number then
                local last = cutoff - 1
                for j = i + 1, #starts do
                    if starts[j].depth <= entry.depth then last = starts[j].p - 1; break end
                end
                if last >= entry.p then
                    sample(entry.p, last)
                    for p = last - 1, math.max(entry.p, last - 10), -1 do add(p) end
                end
                break
            end
        end
        return pages
    end
    add(cutoff - 1)
    add(cutoff - 2)
    local last = cutoff - 1
    for i = #starts, math.max(1, #starts - 2), -1 do
        local first = starts[i].p
        if first <= last then sample(first, last) end
        last = first - 1
    end
    for p = cutoff - 3, cutoff - 12, -1 do add(p) end
    return pages
end

local function previous(ui, question)
    local cutoff = position(ui)
    if cutoff < 2 then return "" end
    local pages, remaining = {}, 14000
    for _, p in ipairs(candidates(ui, cutoff, question)) do
        if remaining < 256 then break end
        local name = chapter(ui, p)
        if name:lower() ~= "contents" and name:lower() ~= "table of contents" then
            local label = ("[Page %d]\n"):format(p) .. (name ~= "" and name .. " — " or "")
            local ok, text = pcall(pageText, ui, p, math.min(1800, remaining - #label - 2))
            local heading = ok and text:lower() or ""
            if ok and text ~= "" and not heading:match("^table of contents%f[%A]")
                    and not heading:match("^contents%f[%A]") then
                pages[#pages + 1] = {p = p, text = label .. text}
                remaining = remaining - #label - #text - 2
            end
        end
    end
    table.sort(pages, function(a, b) return a.p < b.p end)
    local result = {}
    for i, page in ipairs(pages) do result[i] = page.text end
    return table.concat(result, "\n\n")
end

-- The page on screen now, for "Ask AI about this page" from the dashboard.
-- Same extraction as finished pages, so nothing after this page is ever read.
function M.current(ui)
    local ok, result = pcall(function()
        if not (ui and ui.document) then return "" end
        local p = position(ui)
        if p < 1 then return "" end
        return pageText(ui, p, 4500)
    end)
    return ok and result or ""
end

-- The sentence around a held word. The words after it come from the page on
-- screen only, so a sentence that runs onto the next page is cut at the page end.
function M.sentence(ui, before, word)
    before, word = clean(before, 1500), clean(word, 200)
    -- Start after the last sentence end before the word (also the Hindi danda).
    local start = 1
    for _, mark in ipairs({"[%.!?][\"'”’%)]*%s+", "।%s*"}) do
        local pos = 1
        while true do
            local _, stop = before:find(mark, pos)
            if not stop then break end
            start, pos = math.max(start, stop + 1), stop + 1
        end
    end
    local head = before:sub(start)
    local line = clean(head .. " " .. word, 1800)
    -- Find these exact words on the page, then read on to the end of the sentence.
    local page = M.current(ui)
    local near = before
    if #near > 60 then near = near:sub(-60):gsub("^%S*%s", "") end -- drop the cut-off first word
    local tail = clean(near .. " " .. word, 400)
    local _, at = page:find(tail, 1, true)
    if not at then return line end
    local rest = page:sub(at + 1)
    local stop = #rest
    for _, mark in ipairs({"[%.!?]", "।"}) do
        local _, last = rest:find(mark)
        if last then stop = math.min(stop, last) end
    end
    return clean(line .. rest:sub(1, stop), 2200)
end

function M.previous(ui, question)
    local ok, result = pcall(previous, ui, question)
    return ok and result or ""
end

return M
