-- Search results as large, readable rows: title, site, and a short extract.
-- Tap a row to open the page. Hold it for more options.
-- (Added in kindle-companion, 23 Dec 2026; not part of the upstream plugin.)

local Blitbuffer = require("ffi/blitbuffer")
local ButtonTable = require("ui/widget/buttontable")
local Device = require("device")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local GestureRange = require("ui/gesturerange")
local InputContainer = require("ui/widget/container/inputcontainer")
local LineWidget = require("ui/widget/linewidget")
local TextBoxWidget = require("ui/widget/textboxwidget")
local TextWidget = require("ui/widget/textwidget")
local TitleBar = require("ui/widget/titlebar")
local TopContainer = require("ui/widget/container/topcontainer")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local PageText = require("webbrowser_pagetext")
local _ = require("gettext")
local Screen = Device.screen

local function px(n) return Screen:scaleBySize(n) end

local Row = InputContainer:extend{
    result = nil,
    width = nil,
    height = nil,
    on_tap = nil,
    on_hold = nil,
}

function Row:init()
    self.dimen = Geom:new{ x = 0, y = 0, w = self.width, h = self.height }
    local side, top = px(16), px(9)
    local inner = self.width - 2 * side
    local left = self.height - 2 * top

    local title_face = Font:getFace("cfont", 20)
    local title = PageText.tidy(self.result.title)
    if title == "" then title = PageText.nameFromUrl(self.result.url) end
    local title_box = TextBoxWidget:new{ text = title, face = title_face, bold = true, width = inner, line_height = 0.15 }
    local line = title_box:getLineHeight()
    if title_box:getSize().h > 2 * line then  -- at most two lines
        title_box:free()
        title_box = TextBoxWidget:new{
            text = title, face = title_face, bold = true, width = inner, line_height = 0.15,
            height = 2 * line, height_adjust = true, height_overflow_show_ellipsis = true,
        }
    end
    left = left - title_box:getSize().h

    local site = TextWidget:new{
        text = PageText.site(self.result.url), face = Font:getFace("cfont", 15),
        fgcolor = Blitbuffer.COLOR_GRAY_4, max_width = inner,
    }
    left = left - site:getSize().h - px(2)

    local group = VerticalGroup:new{ align = "left", title_box, site }
    local extract = PageText.tidy(self.result.snippet)
    local face = Font:getFace("cfont", 16)
    if extract ~= "" and left > px(22) then
        table.insert(group, VerticalSpan:new{ width = px(2) })
        table.insert(group, TextBoxWidget:new{
            text = extract, face = face, width = inner, line_height = 0.15,
            height = left, height_adjust = true, height_overflow_show_ellipsis = true,
        })
    end

    self[1] = FrameContainer:new{
        bordersize = 0, margin = 0, padding = 0,
        padding_left = side, padding_right = side, padding_top = top, padding_bottom = 0,
        background = Blitbuffer.COLOR_WHITE,
        TopContainer:new{ dimen = Geom:new{ w = inner, h = self.height - top }, group },
    }

    if Device:isTouchDevice() then
        local range = function() return self.dimen end
        self.ges_events = {
            TapRow = { GestureRange:new{ ges = "tap", range = range } },
            HoldRow = { GestureRange:new{ ges = "hold", range = range } },
        }
    end
end

function Row:paintTo(bb, x, y)
    InputContainer.paintTo(self, bb, x, y)
    if self.pressed then bb:invertRect(x, y, self.width, self.height) end
end

function Row:onTapRow()
    self.pressed = true  -- turn the row black at once, so the tap is felt
    UIManager:widgetRepaint(self, self.dimen.x, self.dimen.y)
    UIManager:setDirty(nil, "fast", self.dimen)
    UIManager:forceRePaint()
    self.pressed = nil
    self.on_tap(self.result)
    return true
end

function Row:onHoldRow()
    self.on_hold(self.result)
    return true
end

local ResultsView = InputContainer:extend{
    query = "",
    results = nil,
    per_page = 5,
    page = 1,
    on_open = nil,     -- function(result)
    on_options = nil,  -- function(result)
    on_search = nil,   -- function(query): edit the search
    on_page = nil,     -- function(page): remember the place
    close_callback = nil,
}

function ResultsView:init()
    self.dimen = Geom:new{ x = 0, y = 0, w = Screen:getWidth(), h = Screen:getHeight() }
    self.covers_fullscreen = true
    if Device:hasKeys() then
        self.key_events = {
            Close = { { Device.input.group.Back } },
            NextResults = { { Device.input.group.PgFwd } },
            PreviousResults = { { Device.input.group.PgBack } },
        }
    end
    if Device:isTouchDevice() then
        self.ges_events = {
            SwipeResults = { GestureRange:new{ ges = "swipe", range = self.dimen } },
        }
    end
    self:build()
end

function ResultsView:pageCount()
    return math.max(1, math.ceil(#self.results / self.rows))
end

function ResultsView:build()
    local width, height = self.dimen.w, self.dimen.h
    local titlebar = TitleBar:new{
        width = width, fullscreen = true, align = "left", with_bottom_line = true,
        title = self.query,
        left_icon = "appbar.search",
        left_icon_tap_callback = function() self:editSearch() end,
        close_callback = function() self:onClose() end,
        show_parent = self,
    }

    -- Rows first need the space left between the title and the buttons.
    local function footer()
        local pages = self:pageCount()
        local first, last = self.page <= 1, self.page >= pages
        local buttons
        if first then
            buttons = {
                { text = _("New search"), callback = function() self:editSearch() end },
                { text = last and _("No more results") or _("More results"), enabled = not last,
                  callback = function() self:turn(1) end },
            }
        else
            buttons = {
                { text = _("Previous"), callback = function() self:turn(-1) end },
                { text = string.format(_("%d of %d"), self.page, pages), callback = function() self:turn(1 - self.page) end },
                { text = _("More"), enabled = not last, callback = function() self:turn(1) end },
            }
        end
        return ButtonTable:new{ width = width - px(20), buttons = { buttons }, zero_sep = true, show_parent = self }
    end

    self.rows = self.per_page
    local bottom = footer()
    local space = height - titlebar:getHeight() - bottom:getSize().h
    self.rows = math.max(1, math.min(self.per_page, math.floor(space / px(118))))  -- fewer in landscape
    self.page = math.max(1, math.min(self.page, self:pageCount()))
    bottom = footer()
    local row_height = math.floor(space / self.rows)

    local list = VerticalGroup:new{ align = "left" }
    local start = (self.page - 1) * self.rows
    for i = start + 1, math.min(start + self.rows, #self.results) do
        table.insert(list, Row:new{
            result = self.results[i], width = width, height = row_height - 1,
            on_tap = function(result) self.on_open(result) end,
            on_hold = function(result) self.on_options(result) end,
        })
        table.insert(list, LineWidget:new{
            background = Blitbuffer.COLOR_GRAY_9, dimen = Geom:new{ w = width, h = 1 },
        })
    end

    self[1] = FrameContainer:new{
        width = width, height = height,
        bordersize = 0, margin = 0, padding = 0, background = Blitbuffer.COLOR_WHITE,
        VerticalGroup:new{
            titlebar,
            TopContainer:new{ dimen = Geom:new{ w = width, h = space }, list },
            bottom,
        },
    }
end

function ResultsView:turn(step)
    local page = self.page + step
    if page < 1 or page > self:pageCount() then return true end
    self.page = page
    if self.on_page then self.on_page(page) end
    self:build()
    UIManager:setDirty(self, "ui")
    return true
end

function ResultsView:onNextResults() return self:turn(1) end
function ResultsView:onPreviousResults() return self:turn(-1) end

function ResultsView:onSwipeResults(_, ges)
    if ges.direction == "west" or ges.direction == "north" then return self:turn(1) end
    if ges.direction == "east" or ges.direction == "south" then return self:turn(-1) end
    return true
end

function ResultsView:editSearch()
    self.on_search(self.query)
end

function ResultsView:onClose()
    UIManager:close(self, "ui")
    if self.close_callback then self.close_callback() end
    return true
end

return ResultsView
