-- Reads one web page, a screen at a time.
-- Tap or swipe the text to turn the page. The bar at the bottom has the rest.
-- (Rewritten in kindle-companion, 23 Dec 2026; the interface to main.lua is the upstream one.)

local Blitbuffer = require("ffi/blitbuffer")
local ButtonDialog = require("ui/widget/buttondialog")
local ButtonTable = require("ui/widget/buttontable")
local CenterContainer = require("ui/widget/container/centercontainer")
local Device = require("device")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local InputContainer = require("ui/widget/container/inputcontainer")
local Html = require("webbrowser_html")
local PageText = require("webbrowser_pagetext")
local ScrollHtmlWidget = require("ui/widget/scrollhtmlwidget")
local TitleBar = require("ui/widget/titlebar")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local _ = require("gettext")
local Screen = Device.screen

-- Black text and plain underlined links: light grey and blue look faint on e-ink.
local CSS = [[
@font-face { font-family: 'Page'; src: url('./fonts/noto/NotoSans-Regular.ttf'); }
@font-face { font-family: 'Page'; src: url('./fonts/noto/NotoSans-Bold.ttf'); font-weight: bold; }
@font-face { font-family: 'Page'; src: url('./fonts/noto/NotoSans-Italic.ttf'); font-style: italic; }
@font-face { font-family: 'Page'; src: url('./fonts/noto/NotoSans-BoldItalic.ttf'); font-weight: bold; font-style: italic; }
@page { margin: 0; }
body { margin: 0; padding: 0.5em 0.2em 0 0.8em; line-height: 1.4; color: #000; font-family: 'Page', sans-serif; }
p { margin: 0 0 0.7em 0; }
a { color: #000; text-decoration: underline; }
h1 { font-size: 1.35em; margin: 0.3em 0 0.5em 0; line-height: 1.2; }
h2 { font-size: 1.2em; margin: 0.9em 0 0.4em 0; line-height: 1.2; }
h3, h4, h5, h6 { font-size: 1.05em; margin: 0.8em 0 0.3em 0; }
ul, ol { margin: 0 0 0.7em 0; padding-left: 1.3em; }
li { margin: 0 0 0.3em 0; }
blockquote { margin: 0.6em 0; padding-left: 0.8em; border-left: 3px solid #000; }
pre, code { font-family: 'Droid Sans Mono', monospace; font-size: 0.85em; }
table { font-size: 0.9em; }
td, th { padding: 0.2em 0.5em 0.2em 0; vertical-align: top; }
]]

local SMALLEST, LARGEST, NORMAL = 16, 34, 21

local MarkdownViewer = InputContainer:extend{
    title = "",
    source_url = nil,
    markdown = "",
    font_size = nil,
    back_text = nil,     -- "Results", or "Back" when there is an earlier page
    on_back = nil,
    on_link = nil,
    on_close = nil,
    on_save = nil,
    on_bookmark = nil,
    on_font_size = nil,  -- function(size): remember the choice
}

function MarkdownViewer:init()
    self.dimen = Geom:new{ x = 0, y = 0, w = Screen:getWidth(), h = Screen:getHeight() }
    self.covers_fullscreen = true
    self.font_size = math.max(SMALLEST, math.min(LARGEST, tonumber(self.font_size) or NORMAL))
    if Device:hasKeys() then
        self.key_events = { Close = { { Device.input.group.Back } } }
    end
    self.html = Html.render(self.markdown)
    self:build()
end

function MarkdownViewer:build(ratio)
    local width, height = self.dimen.w, self.dimen.h
    local titlebar = TitleBar:new{
        width = width, align = "left", with_bottom_line = true,
        title = PageText.tidy(self.title),
        subtitle = PageText.site(self.source_url),
        close_callback = function() self:onClose() end,
        show_parent = self,
    }
    self.button_table = ButtonTable:new{
        width = width - Screen:scaleBySize(20),
        zero_sep = true,
        show_parent = self,
        buttons = { {
            { text = self.back_text or _("Back"), callback = function() self:handleBack() end },
            { id = "previous", text = "◀", callback = function() self:turn(-1) end },
            { id = "place", text = "0 / 0", callback = function() self:turn(0) end },
            { id = "next", text = "▶", callback = function() self:turn(1) end },
            { text = _("Options"), callback = function() self:showOptions() end },
        } },
    }
    local bar_height = self.button_table:getSize().h

    if self.scroll_widget then self.scroll_widget:free() end
    self.scroll_widget = ScrollHtmlWidget:new{
        html_body = self.html,
        css = CSS,
        default_font_size = Screen:scaleBySize(self.font_size),
        width = width,
        height = height - titlebar:getHeight() - bar_height,
        dialog = self,
        html_link_tapped_callback = function(link) self:onLinkTapped(link) end,
    }
    if ratio and ratio > 0 then self.scroll_widget:scrollToRatio(ratio) end
    -- Called by the widget itself on every tap, swipe and scroll-bar jump.
    self.scroll_widget.scroll_callback = function() self:showPlace(true) end
    self:showPlace(false)

    self[1] = FrameContainer:new{
        width = width, height = height,
        bordersize = 0, margin = 0, padding = 0, background = Blitbuffer.COLOR_WHITE,
        VerticalGroup:new{
            titlebar,
            self.scroll_widget,
            CenterContainer:new{ dimen = Geom:new{ w = width, h = bar_height }, self.button_table },
        },
    }
end

function MarkdownViewer:place()
    local box = self.scroll_widget.htmlbox_widget
    return box.page_number or 1, math.max(1, box.page_count or 1)
end

function MarkdownViewer:showPlace(draw)
    local page, pages = self:place()
    local label = self.button_table:getButtonById("place")
    label:setText(string.format("%d / %d", page, pages), label.width)
    self.button_table:getButtonById("previous"):enableDisable(page > 1)
    self.button_table:getButtonById("next"):enableDisable(page < pages)
    if draw then UIManager:setDirty(self, "partial") end
end

function MarkdownViewer:turn(step)
    if step == 0 then  -- tapping "3 / 12" goes back to the top
        self.scroll_widget:scrollToRatio(0)
    else
        self.scroll_widget:scrollText(step)
    end
end

function MarkdownViewer:setFontSize(size)
    size = math.max(SMALLEST, math.min(LARGEST, size))
    if size == self.font_size then return end
    local ratio = self.scroll_widget:getCurrentRatio()  -- stay near the same place
    self.font_size = size
    if self.on_font_size then self.on_font_size(size) end
    self:build(ratio)
    UIManager:setDirty(self, "ui")
end

function MarkdownViewer:showOptions()
    local dialog
    local function item(text, action)
        return { {
            text = text,
            callback = function()
                UIManager:close(dialog)
                action()
            end,
        } }
    end
    dialog = ButtonDialog:new{
        buttons = {
            {
                -- these two leave the box open: finding a good size takes a few taps
                { text = _("Smaller text"), callback = function() self:setFontSize(self.font_size - 2) end },
                { text = _("Larger text"), callback = function() self:setFontSize(self.font_size + 2) end },
            },
            item(_("Bookmark this page"), function() if self.on_bookmark then self.on_bookmark() end end),
            item(_("Save for offline"), function() if self.on_save then self.on_save() end end),
            item(_("Close the browser"), function() self:onClose() end),
        },
    }
    UIManager:show(dialog)
end

function MarkdownViewer:handleBack()
    if self.on_back then self.on_back() else self:onClose() end
end

function MarkdownViewer:onLinkTapped(link)
    local target = type(link) == "table" and (link.uri or link.url or link.href) or link
    if self.on_link and type(target) == "string" and target ~= "" then self.on_link(target) end
end

function MarkdownViewer:onClose()
    UIManager:close(self, "full")  -- a full flash clears the leftover text
    if self.on_close then self.on_close() end
    return true
end

-- main.lua calls this after showing a new page.
function MarkdownViewer:refreshAfterNavigation()
    UIManager:setDirty(self, "full")
end

return MarkdownViewer
