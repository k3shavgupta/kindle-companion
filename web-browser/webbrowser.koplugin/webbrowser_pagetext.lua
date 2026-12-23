-- Turns a web address into clean, readable text.
--   1. Ask the Jina reader for the page without menus and pictures.
--   2. If Jina is refused or finds almost nothing, fetch the site directly
--      and pull the text out here on the Kindle.
--   3. If that finds no text either, ask Jina to run the page's scripts (slow).
-- (Added in kindle-companion, 23 Dec 2026; not part of the upstream plugin.)

local Utils = require("webbrowser_utils")
local logger = require("logger")
local util = require("util")

local PageText = {}

local GATEWAY = "https://r.jina.ai/"
local MIN_TEXT = 200          -- fewer letters than this is not a real page
local MAX_TEXT = 60 * 1024    -- keeps very long pages quick to lay out
local AGENT = "Mozilla/5.0 (compatible; KOReader)"

local function trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end

-- "https://www.bbc.com/news?x=1" -> "bbc.com"
function PageText.site(url)
    local host = type(url) == "string" and url:match("^%a[%w+.-]*://([^/?#]+)") or nil
    return host and host:gsub("^www%.", ""):gsub(":%d+$", "") or ""
end

-- A name for a page without a title: "https://a.com/e-ink-display.html" -> "e ink display"
function PageText.nameFromUrl(url)
    local path = (url or ""):gsub("[?#].*$", ""):match("^%a[%w+.-]*://[^/]+/(.+)$") or ""
    local name = path:gsub("/+$", ""):match("([^/]+)$") or ""
    name = name:gsub("%%(%x%x)", function(hex) return string.char(tonumber(hex, 16)) end)
    name = trim((name:gsub("%.%a%w?%w?%w?$", ""):gsub("[-_+]+", " ")))
    return name:find("%a%a") and name:sub(1, 1):upper() .. name:sub(2) or PageText.site(url)
end

-- One plain line from a title or extract that may hold Markdown or HTML.
function PageText.tidy(text)
    if type(text) ~= "string" then return "" end
    text = text:gsub("!%b[]%b()", " ")                 -- pictures
    text = text:gsub("%[([^%]]*)%]%b()", "%1")         -- links keep their words
    text = text:gsub("<[^<>]*>", " ")
    text = text:gsub("https?://%S+", " ")
    text = util.htmlEntitiesToUtf8(text)
    text = text:gsub("[*_`#|]+", " "):gsub("%-%-%-+", " "):gsub("%[%.%.%.%]", "…")
    return trim((text:gsub("%s+", " ")))
end

-- Letters outside links: tells an article from a menu.
local function plainLength(markdown)
    local plain = markdown:gsub("%b[]%b()", ""):gsub("[%s%p]+", "")
    return #plain
end

local JUNK = {
    ["advertisement"] = true, ["skip to content"] = true, ["skip to main content"] = true,
    ["jump to content"] = true, ["site search"] = true, ["search"] = true, ["share"] = true,
    ["save"] = true, ["sign in"] = true, ["log in"] = true, ["subscribe"] = true,
    ["menu"] = true, ["close"] = true, ["read more"] = true, ["loading..."] = true, ["loading…"] = true,
}

function PageText.cleanMarkdown(text)
    text = text:gsub("\r", "")
    text = text:gsub("!%b[]%b()", "")          -- pictures
    text = text:gsub("(%b[])(%b())", function(words, target)
        if words:find("\n%s*\n") then return nil end
        words = trim((words:sub(2, -2):gsub("%s*#+%s+", " "):gsub("%s+", " ")))
        local url = target:sub(2, -2):match("^%s*<?([^%s>]+)")  -- without the hover text
        if words == "" then return "" end
        if not url or url:match("^javascript:") or url:match("^blob:") or url:match("^data:") then return words end
        return "[" .. words .. "](" .. url .. ")"
    end)

    -- Drop button labels, and long runs of link-only lines (menus). A page that is
    -- mostly links, such as a news front page, keeps them: there they are the content.
    local keep_links = plainLength(text) < 1500
    local out, run = {}, {}
    local function flush()
        if keep_links or #run < 8 then
            for _, line in ipairs(run) do out[#out + 1] = line end
        end
        run = {}
    end
    for line in (text .. "\n"):gmatch("(.-)\n") do
        local bare = trim(line)
        local words = bare:gsub("%[([^%]]*)%]%b()", "%1"):gsub("^[%*%-%+]%s+", "")
        if JUNK[words:lower()] or bare:match("^[%*%-%+]?%s*%[[ x]?%]$") or bare:match("^[%*%-%+]$") then
            line = nil
        end
        if line then
            local rest = bare:gsub("%b[]%b()", ""):gsub("[%s%p]+", "")
            if bare == "" then
                if #run > 0 then run[#run + 1] = line else out[#out + 1] = line end
            elseif rest == "" and bare:find("](", 1, true) then
                run[#run + 1] = line
            else
                flush()
                out[#out + 1] = line
            end
        end
    end
    flush()
    return trim((table.concat(out, "\n"):gsub("\n%s*\n%s*\n+", "\n\n")))
end

local function removeBlocks(html, tag)
    -- Case was settled earlier: tag names are lower case by now.
    return (html:gsub("<" .. tag .. "[%s>].-</" .. tag .. "%s*>", " "))
end

-- The longest <article>, else <main>, else the body.
local function mainPart(html)
    for _, tag in ipairs({ "article", "main" }) do
        local best = ""
        for part in html:gmatch("<" .. tag .. "[%s>].-</" .. tag .. "%s*>") do
            if #part > #best then best = part end
        end
        if #(best:gsub("<[^>]*>", ""):gsub("%s+", "")) >= MIN_TEXT then return best end
    end
    return html:match("<body.->(.*)</body>") or html
end

function PageText.htmlToMarkdown(html, url)
    local title = html:match("<[tT][iI][tT][lL][eE][^>]*>(.-)</[tT][iI][tT][lL][eE]>")
    html = html:gsub("<!%-%-.-%-%->", " ")
    html = html:gsub("<(/?)(%a[%w]*)", function(slash, name) return "<" .. slash .. name:lower() end)
    for _, tag in ipairs({ "script", "style", "noscript", "svg", "template", "iframe", "head" }) do
        html = removeBlocks(html, tag)
    end
    html = mainPart(html)
    for _, tag in ipairs({ "nav", "footer", "aside", "form", "button", "select", "figure" }) do
        html = removeBlocks(html, tag)
    end

    html = html:gsub("%s+", " ")
    -- Neighbours such as "<a>Name</a><span>5 June</span>" need a space between them.
    html = html:gsub("(</%a+>)(<%a)", function(closing, opening)
        if closing == "</span>" or closing == "</a>" or closing == "</time>" then return closing .. " " .. opening end
    end)
    html = html:gsub("<a%s([^>]*)>(.-)</a>", function(attributes, words)
        words = trim((words:gsub("<[^>]*>", " "):gsub("%s+", " "):gsub("[%[%]]", "")))
        local href = attributes:match('href%s*=%s*"([^"]*)"') or attributes:match("href%s*=%s*'([^']*)'")
        if words == "" then return " " end
        if not href or href == "" or href:sub(1, 1) == "#" or href:match("^javascript:") then return words end
        href = Utils.absolute_url(url, util.htmlEntitiesToUtf8(href)):gsub("%s", "%%20"):gsub("%(", "%%28"):gsub("%)", "%%29")
        return "[" .. words .. "](" .. href .. ")"
    end)
    for level = 1, 6 do
        html = html:gsub("<h" .. level .. "[^>]*>(.-)</h" .. level .. ">", function(words)
            words = trim((words:gsub("<[^>]*>", " "):gsub("%s+", " ")))
            return words ~= "" and ("\n\n" .. ("#"):rep(level) .. " " .. words .. "\n\n") or " "
        end)
    end
    html = html:gsub("<li[^>]*>", "\n* "):gsub("<br[^>]*>", "\n"):gsub("</t[dh]>", "  ")
    html = html:gsub("</?(%a%w*)[^>]*>", function(tag)
        if tag == "p" or tag == "div" or tag == "section" or tag == "ul" or tag == "ol"
            or tag == "table" or tag == "tr" or tag == "blockquote" or tag == "pre" then
            return "\n\n"
        end
        return ""
    end)
    html = util.htmlEntitiesToUtf8(html):gsub("\194\160", " ")
    html = html:gsub("[ \t]+", " "):gsub("\n +", "\n"):gsub(" +\n", "\n")
    return PageText.cleanMarkdown(html), PageText.tidy(title)
end

-- Splits Jina's header lines from the page text.
function PageText.parseGateway(reply)
    local head, body = reply:match("^(.-)Markdown Content:%s*\n(.*)$")
    if not body then head, body = "", reply end
    local warning = head:match("Warning: Target URL returned error ([^\n]+)")
    return body, trim(head:match("Title: ([^\n]*)") or ""), warning
end

local function limit(text)
    if #text <= MAX_TEXT then return text end
    local cut = text:sub(1, MAX_TEXT):match("^(.*)\n") or text:sub(1, MAX_TEXT)
    return cut .. "\n\n*This page is very long. Only the first part is shown.*"
end

-- Words the reader can act on, in place of "wantread" or "HTTP/1.1 403".
local function explain(err)
    err = tostring(err or ""):lower()
    if err:find("403") or err:find("401") or err:find("451") or err:find("forbidden") then
        return "This site does not allow simple browsers like this one. Try another result."
    elseif err:find("404") or err:find("410") then
        return "This page no longer exists. Try another result."
    elseif err:find("429") then
        return "Too many pages in a short time. Wait a minute, then try again."
    elseif err:find("refused") or err:find("http/1.1 5") or err:find("http 5") then
        return "This site is not working right now. Try another result."
    elseif err:find("host") or err:find("resolve") or err:find("network") or err:find("unreachable") then
        return "The Kindle could not reach the internet. Check Wi-Fi, then try again."
    elseif err:find("want") or err:find("timeout") or err:find("closed") then
        return "The site took too long to answer. Try again, or try another result."
    end
    return "This page has no readable text. Try another result."
end

-- One try through the reader service. Returns text, title   or   nil, problem
-- "direct" reads the page as sent, in 1-2 seconds. "browser" also runs the page's
-- scripts, which can take 15 seconds or more, so it is only a last resort.
local function viaGateway(url, get, engine)
    local ok, reply = get(GATEWAY .. Utils.strip_fragment(url), {
        ["user-agent"] = AGENT,
        ["x-engine"] = engine,
        ["x-timeout"] = "10",
        ["x-no-cache"] = engine == "browser" and "true" or nil,  -- else it repeats the "direct" answer
        ["x-retain-images"] = "none",
        ["x-remove-selector"] = "nav, header, footer, aside, form, [role=navigation], [role=banner], [role=contentinfo]",
    })
    if not ok then return nil, tostring(reply) end
    local body, title, warning = PageText.parseGateway(reply)
    local text = PageText.cleanMarkdown(body)
    if warning then return nil, warning end
    if #text < MIN_TEXT then return nil, "no text" end
    return limit(text), title
end

-- `get` is function(url, headers) -> ok, body or error, headers
-- Returns text, title   or   nil, message
function PageText.load(url, get)
    url = url:gsub("^" .. GATEWAY:gsub("%p", "%%%0"), "")
    url = Utils.decode_result_url(url)
    -- Addresses with Hindi or other letters must be sent as %XX codes.
    url = url:gsub("[^\33-\126]", function(char) return ("%%%02X"):format(char:byte()) end)
    local adapters_ok, SiteAdapters = pcall(require, "webbrowser_site_adapters")
    local special = adapters_ok and SiteAdapters:find(url)
    local gateway = not special and not Utils.is_loopback_url(url)
    local text, title, problem

    if gateway then
        text, title = viaGateway(url, get, "direct")
        if text then return text, title end
        problem = title
        logger.info("webbrowser: reader service failed for", PageText.site(url), problem)
    end

    local ok, reply, headers = get(url, { ["user-agent"] = AGENT, ["accept"] = "text/html,*/*", ["accept-language"] = "en-IN,en;q=0.9,hi;q=0.8" })
    if not ok then
        if problem and problem:find("422") and tostring(reply):lower():find("host") then
            return nil, "There is no site at this address. Check the spelling."
        end
        -- "Page not found" from either side is the more useful answer.
        return nil, explain(problem and problem:find("404") and problem or reply)
    end
    local kind = headers and headers["content-type"] or "text/html"
    if not kind:find("html") and not kind:find("text/plain") then
        return nil, "This link is a file, not a page. Hold the result and choose “Save for offline”."
    end
    if special then
        local adapted = SiteAdapters:apply({ url = url, body = reply, headers = headers })
        if type(adapted) == "string" and adapted ~= "" then reply = adapted end
    end
    text, title = PageText.htmlToMarkdown(reply, url)
    if #text >= MIN_TEXT then return limit(text), title end

    -- The site answered, but the text only appears once its scripts have run.
    if gateway then
        text, title = viaGateway(url, get, "browser")
        if text then return text, title end
        problem = title
    end
    return nil, explain(problem)
end

return PageText
