-- Turns page text (Markdown) into HTML for the page reader.
-- KOReader's own converter breaks when a paragraph holds more than one link.
-- (Added in kindle-companion, 23 Dec 2026; not part of the upstream plugin.)

local Html = {}

local function trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end

-- Keeps entities such as &amp; that are already in the text.
local function escape(s)
    s = s:gsub("&(#?%w*;?)", function(rest)
        if rest:match("^%a%w*;$") or rest:match("^#%d+;$") or rest:match("^#[xX]%x+;$") then return "&" .. rest end
        return "&amp;" .. rest
    end)
    return (s:gsub("<", "&lt;"):gsub(">", "&gt;"))
end

local function emphasis(text)
    text = text:gsub("%*%*%*(%S.-)%*%*%*", "<b><i>%1</i></b>")
    text = text:gsub("%*%*(%S.-)%*%*", "<b>%1</b>")
    text = text:gsub("%*([^%s%*][^%*]*)%*", "<i>%1</i>")
    -- "_" counts only at the edge of a word: snake_case_names stay as they are.
    text = (" " .. text .. " "):gsub("([%s%p])__(%S.-)__([%s%p])", "%1<b>%2</b>%3")
    text = text:gsub("([%s%p])_([^%s_][^_]*)_([%s%p])", "%1<i>%2</i>%3")
    return trim((text:gsub("~~(%S.-)~~", "%1"):gsub("%*%*+", "")))
end

-- Links, code and escaped marks are set aside as \1n\1 while bold and italic
-- are worked out, so the marks inside an address are left alone.
local function inline(text)
    local kept = {}
    local function keep(html)
        kept[#kept + 1] = html
        return "\1" .. #kept .. "\1"
    end
    local function restore(html)
        local count
        repeat html, count = html:gsub("\1(%d+)\1", function(n) return kept[tonumber(n)] end) until count == 0
        return html
    end
    text = text:gsub("\1", "")
    text = text:gsub("\\([%p])", function(mark) return keep(escape(mark)) end)
    text = text:gsub("`+([^`]+)`+", function(code) return keep("<code>" .. escape(code) .. "</code>") end)
    text = text:gsub("(%b[])(%b())", function(words, url)
        words = trim(words:sub(2, -2))
        if words == "" then return "" end
        url = trim(url:sub(2, -2)):match("^<?([^%s>]*)")
        return keep('<a href="' .. escape(url):gsub('"', "&quot;") .. '">' .. emphasis(escape(words)) .. "</a>")
    end)
    return restore(emphasis(escape(text)))
end
Html.inline = inline

local function listItem(line)
    local indent, mark, words = line:match("^(%s*)([%*%-%+])%s+(.*)$")
    if mark then return #indent, "ul", words end
    indent, mark, words = line:match("^(%s*)(%d+)[%.%)]%s+(.*)$")
    if mark then return #indent, "ol", words end
end

local function isRule(line)
    local bare = line:gsub("%s", "")
    return #bare >= 3 and (bare:match("^%-+$") or bare:match("^%*+$") or bare:match("^_+$")) ~= nil
end

local function cells(line)
    local out = {}
    for cell in (trim(line):gsub("^|", ""):gsub("|$", "") .. "|"):gmatch("(.-)|") do out[#out + 1] = trim(cell) end
    return out
end

local function isTableRule(line)
    return line ~= nil and line:find("-", 1, true) and line:find("|", 1, true) and not line:find("[^%s|:%-]")
end

function Html.render(markdown)
    local lines, out = {}, {}
    for line in ((markdown or ""):gsub("\r", ""):gsub("\t", "    ") .. "\n"):gmatch("(.-)\n") do lines[#lines + 1] = line end
    local function put(html) out[#out + 1] = html end

    local paragraph, breaks = {}, {}
    local function endParagraph(tag)
        if #paragraph == 0 then return end
        -- join first, so bold or a link may run over a line end
        local text = {}
        for i, line in ipairs(paragraph) do text[i] = trim(line) .. (breaks[i] and i < #paragraph and "\3" or "") end
        local html = inline(table.concat(text, " ")):gsub("%s*\3%s*", "<br/>")
        if html ~= "" then put("<" .. (tag or "p") .. ">" .. html .. "</" .. (tag or "p") .. ">") end
        paragraph, breaks = {}, {}
    end

    local i = 1
    while i <= #lines do
        local line = lines[i]
        local bare = trim(line)
        local indent, kind = listItem(line)
        if bare == "" then
            endParagraph()
        elseif bare:match("^```") or bare:match("^~~~") then
            endParagraph()
            local fence, code = bare:sub(1, 3), {}
            i = i + 1
            while i <= #lines and trim(lines[i]):sub(1, 3) ~= fence do
                code[#code + 1] = escape(lines[i])
                i = i + 1
            end
            put("<pre>" .. table.concat(code, "\n") .. "</pre>")
        elseif bare:match("^#+%s") and #bare:match("^#+") <= 6 then
            endParagraph()
            local level, words = #bare:match("^#+"), inline((bare:gsub("^#+%s+", ""):gsub("%s+#+$", "")))
            if words ~= "" then put(("<h%d>%s</h%d>"):format(level, words, level)) end
        elseif #paragraph > 0 and bare:match("^===+$") then
            endParagraph("h1")
        elseif #paragraph > 0 and bare:match("^%-%-%-+$") then
            endParagraph("h2")
        elseif isRule(line) then
            endParagraph()
            put("<hr/>")
        elseif bare:sub(1, 1) == ">" then
            endParagraph()
            local quote = {}
            while i <= #lines and trim(lines[i]):sub(1, 1) == ">" do
                quote[#quote + 1] = (trim(lines[i]):gsub("^>%s?", ""))
                i = i + 1
            end
            i = i - 1
            put("<blockquote>" .. Html.render(table.concat(quote, "\n")) .. "</blockquote>")
        elseif bare:find("|", 1, true) and isTableRule(lines[i + 1]) then
            endParagraph()
            local function row(source, tag)
                local html = {}
                for _, cell in ipairs(cells(source)) do html[#html + 1] = "<" .. tag .. ">" .. inline(cell) .. "</" .. tag .. ">" end
                return "<tr>" .. table.concat(html) .. "</tr>"
            end
            local rows = {}
            if bare:find("[^%s|]") then rows[1] = row(line, "th") end
            i = i + 2
            while i <= #lines and lines[i]:find("|", 1, true) do
                rows[#rows + 1] = row(lines[i], "td")
                i = i + 1
            end
            i = i - 1
            put("<table>" .. table.concat(rows) .. "</table>")
        elseif kind then
            endParagraph()
            local open = {}  -- the lists open now, outermost first
            local function close()
                put("</li></" .. table.remove(open).kind .. ">")
            end
            while i <= #lines do
                local at, what, words = listItem(lines[i])
                if at then
                    while #open > 1 and at < open[#open].indent do close() end
                    if #open == 0 or at > open[#open].indent + 1 then
                        put("<" .. what .. "><li>")
                        open[#open + 1] = { kind = what, indent = at }
                    else
                        put("</li><li>")
                    end
                    i = i + 1
                    -- lines that carry on the same item
                    while i <= #lines and trim(lines[i]) ~= "" and not listItem(lines[i])
                        and not trim(lines[i]):match("^#+%s") and not trim(lines[i]):match("^```") do
                        words = words .. " " .. trim(lines[i])
                        i = i + 1
                    end
                    put(inline(words))
                elseif trim(lines[i]) == "" then
                    -- a blank line ends the list unless another item follows
                    local ahead = i
                    while ahead <= #lines and trim(lines[ahead]) == "" do ahead = ahead + 1 end
                    if ahead > #lines or not listItem(lines[ahead]) then break end
                    i = ahead
                else
                    break
                end
            end
            while #open > 0 do close() end
            i = i - 1
        else
            paragraph[#paragraph + 1] = line
            breaks[#paragraph] = line:match("%S  +$") ~= nil
        end
        i = i + 1
    end
    endParagraph()
    return table.concat(out, "\n")
end

return Html
