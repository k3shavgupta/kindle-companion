-- Run with luajit tests/test_books.lua. Do not require KOReader or a real library.
package.loaded["libs/libkoreader-lfs"] = {}
local books = dofile("kindle/trmnl.koplugin/trmnlbooks.lua")
local function document(file)
    local data = {last_xpointer="saved", bookmarks={"A"}, style_tweaks={unrelated=true}}
    return {
        doc_settings = {
            readSetting = function(_, key) return data[key] end,
            saveSetting = function(_, key, value) data[key] = value end,
        },
        document = {file=file},
    }, data
end
local name = "/Example - 0123456789abcdef"
local ui, data = document(books.dir..name..".epub")
books:applyLayout(ui)
assert(data.font_face=="Bookerly" and data.copt_font_size==28 and data.copt_line_spacing==120)
assert(data.copt_h_page_margins[1]==32 and data.copt_h_page_margins[2]==32)
assert(data.copt_t_page_margin==26 and data.copt_b_page_margin==24 and data.hyphenation==false)
assert(data.style_tweaks.unrelated and data.style_tweaks.text_align_most_left)
assert(data.last_xpointer=="saved" and data.bookmarks[1]=="A")
data.copt_font_size=26
data.hyphenation=true
data.style_tweaks.text_align_most_left=false
books:applyLayout(ui)
assert(data.copt_font_size==26 and data.hyphenation and not data.style_tweaks.text_align_most_left)
local old, saved = document(books.dir..name..".epub")
saved.aviato_layout_applied=true
saved.copt_h_page_margins={22,22}
saved.copt_font_size=26
saved.font_face="Noto Serif"
saved.copt_line_spacing=125
saved.copt_b_page_margin=30
saved.hyphenation=true
books:applyLayout(old)
assert(saved.font_face=="Bookerly" and saved.copt_font_size==28 and saved.copt_h_page_margins[1]==32)
assert(saved.copt_line_spacing==125 and saved.copt_b_page_margin==30 and saved.hyphenation)
assert(not saved.style_tweaks.text_align_most_left and saved.style_tweaks.unrelated)
assert(saved.last_xpointer=="saved" and saved.bookmarks[1]=="A" and saved.aviato_layout_applied==2)
local custom, prefs = document(books.dir..name..".epub")
prefs.font_face="Custom"
prefs.copt_h_page_margins={12,24}
prefs.style_tweaks.lineheight_all_inherit=false
books:applyLayout(custom)
assert(prefs.font_face=="Custom" and prefs.copt_h_page_margins[2]==24)
assert(prefs.style_tweaks.lineheight_all_inherit==false)
for _,path in ipairs({books.dir..name..".pdf", books.dir.."/other.epub", "/elsewhere"..name..".epub"}) do
    local other, settings = document(path)
    books:applyLayout(other)
    assert(not settings.copt_font_size and not settings.aviato_layout_applied)
end
print("PASS: reader defaults preserve position, annotations, later edits and unrelated files")
