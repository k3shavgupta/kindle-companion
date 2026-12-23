-- Settings for the KOReader Web Browser plugin (v0.8.0).
-- The full list of options is in webbrowser_configuration.sample.lua.

-- The Tavily search key lives in its own file, so this file holds no secrets.
-- "mac-tools/Set Kindle search key.command" writes it, or create the file by hand.
local function read_key()
    local path = require("datastorage"):getSettingsDir() .. "/webbrowser_tavily.key"
    local f = io.open(path, "r")
    if not f then return nil end            -- no key yet
    local key = (f:read("*l") or ""):gsub("%s+", "")
    f:close()
    return key ~= "" and key or nil
end

local tavily_key = read_key()

return {
    -- Tavily when there is a key. DuckDuckGo needs no key but often blocks
    -- the Kindle, which shows up as "No results found".
    engine = tavily_key and "tavily_api" or "duckduckgo",

    results_per_page = 5,            -- shown at once; "More results" shows the rest

    engines = {
        tavily_api = {
            name = "tavily_api",
            display_name = "Tavily",
            base_url = "https://api.tavily.com/search",
            api_key = tavily_key,
            visible = tavily_key ~= nil,    -- hide it in the menu until it can work
            search_depth = "basic",         -- 1 credit per search
            topic = "general",
            max_results = 10,               -- fetched; see results_per_page above
        },
        duckduckgo = {
            name = "duckduckgo",
            display_name = "DuckDuckGo",
            base_url = "https://duckduckgo.com",
            search_path = "/html/",
            language = "en",
            country = "us",                 -- prefer results for this country
            max_results = 10,               -- fetched; see results_per_page above
        },
    },

    -- How a tapped result opens:
    --   "markdown" = clean text over the current screen; the book stays open.
    --                Pages come through r.jina.ai, so Jina sees the page address.
    --   "cre"      = fetched straight from the site, opened like a book.
    render_type = "markdown",

    download_images = false,         -- text only: faster and lighter
    use_stylesheets = false,         -- site styles often look bad on e-ink
    keep_old_website_files = false,  -- do not pile up old pages on the Kindle

    -- Adds "Web Search" to the menu shown when you select text in a book.
    search_highlighted_text = true,

    search_history_limit = 10,
    website_history_limit = 50,
    duplicate_entry_on_website_history = false,

    -- File types KOReader may open straight from a link.
    supported_file_types = { "epub", "pdf", "txt", "html", "htm", "xhtml", "md" },
}
