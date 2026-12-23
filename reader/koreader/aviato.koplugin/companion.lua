-- No background network requests. Read the previous page in today's layout,
-- and collect matching highlights only when the reader asks a library question.
local M = {}
local function clean(s, limit)
    if type(s) ~= "string" then return "" end
    s = s:gsub("[%c%s]+", " "):gsub("^ ", ""):gsub(" $", "")
    if #s <= limit then return s end
    while limit > 0 and s:byte(limit+1) >= 128 and s:byte(limit+1) < 192 do limit = limit-1 end
    return s:sub(1,limit)
end

function M.preview(ui, passages, page)
    if page < 2 or page ~= passages.describe(ui).page then return end
    for p = page-1, math.max(1, page-3), -1 do
        local text = passages.previous(ui, "page " .. p)
        local n, line = text:match("^%[Page (%d+)%]\n([^\n]+)$")
        if tonumber(n) == p and #line > 20 then
            local tail = line
            if #line > 300 then
                local last = line:sub(-300):gsub("^%S*%s+", "")
                if #last < 40 or #last >= 300 then last = clean(line, 290) .. "…" else last = "…" .. last end
                tail = last
            end
            return p, tail
        end
    end
end

local ignore = {}
for word in ("the and about from what did have has highlights highlight highlighted books library across that this which how are was with for say my find tell show read"):gmatch("%S+") do
    ignore[word] = true
end

function M.highlights(ui, history, question, isDaily)
    local terms, best, seen = {}, {}, {}
    for w in question:lower():gmatch("[^%s%p]+") do
        if #w > 1 and not ignore[w] then terms[#terms+1] = w end
    end
    local function collect(path, props, annotations)
        if not path or isDaily(path) then return end
        local title = clean(props.display_title or props.title or path:match("[^/]+$"), 260)
        if title == "" then title = "Kindle" end
        for _, item in ipairs(annotations or {}) do
            local text = clean(item.text, 1300)
            -- A bookmark may have a page label but no selected range.
            if item.pos0 and item.pos1 and text ~= "" and not seen[text] then
                local lower, score = (text .. " " .. title):lower(), 0
                for _, term in ipairs(terms) do
                    if lower:find(term, 1, true) then score = score+1 end
                end
                if score > 0 or #terms == 0 then
                    seen[text] = true
                    local page = tonumber(item.pageno)
                    best[#best+1] = { score=score, date=tostring(item.datetime or ""), mark={
                        title=title, text=text, page=page and page >= 1 and page < 100000000 and math.floor(page) or nil,
                    } }
                end
            end
        end
    end
    local current = ui.document and ui.document.file
    if current and ui.annotation then collect(current, ui.doc_props or {}, ui.annotation.annotations) end
    for i, entry in ipairs(history.hist or {}) do
        if i > 100 then break end
        if entry.file and (entry.file ~= current or not ui.annotation) and not isDaily(entry.file) then
            pcall(function()
                local file = require("docsettings"):findSidecarFile(entry.file, true)
                if not file then return end
                local settings = require("luasettings"):open(file)
                collect(entry.file, settings:readSetting("doc_props", {}), settings:readSetting("annotations", {}))
            end)
        end
    end
    table.sort(best, function(a,b)
        if a.score ~= b.score then return a.score > b.score end
        return a.date > b.date
    end)
    local result = {}
    for i=1, math.min(12, #best) do result[i] = best[i].mark end
    if #result > 0 then return result end -- omit rather than encoding an empty Lua table as an object
end

function M.sources(sources)
    local lines = {}
    for i, s in ipairs(sources or {}) do
        lines[#lines+1] = "[" .. i .. "] " .. s.title .. "\n" .. s.location .. "\n\n" .. s.text
    end
    return table.concat(lines, "\n\n──────────\n\n")
end
return M
