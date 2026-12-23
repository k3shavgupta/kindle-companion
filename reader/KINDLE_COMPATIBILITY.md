# Kindle compatibility

Target: Kindle 8th gen (2016), 6" 800×600 e-ink, stock "Experimental Browser" (old WebKit).

**Status: partly checked on a real Kindle.** Everything below is followed in code and checked by automated tests in desktop Chrome at 600×800 with JavaScript disabled. Results from the device are in the checklist at the bottom. Reports from other models are welcome.

## Rules the pages follow

| Rule | How it is enforced |
|---|---|
| Works with JavaScript disabled | No scripts at all; CSP `script-src 'none'`; Playwright runs with JS off. |
| No CDNs, web fonts or external assets | Only `/static/kindle.css` from the server. |
| No localStorage, WebSockets, service workers | Not used; state is server-side. |
| No CSS Grid or Flexbox, no transitions, no colour | Tables for side-by-side buttons; a test fails on grid/flex/transition or non-grey colours. |
| Big tap targets | Buttons ≥ 44 px tall, full width. |
| Pagination instead of scrolling | Previous / Next pages sized by font, spacing and a "page fill" setting. |
| Slow AI | Sync wait up to 25 s, then a "Check again" page with a 12 s meta refresh. |
| Forms | Plain `<form method="post">`; every action is a POST button, never a GET link. |
| Hindi | If Devanagari renders badly, Settings → "Hindi as images" renders Hindi answers as PNG on the server. |

## Physical device checklist

Fill in on the Kindle (date, firmware, result):

| # | Check | Result |
|---|---|---|
| 1 | `/pair` loads and the PIN form submits | 2026-12-23, fw 5.16.2.1.1: **Pass.** GET and POST `/pair` from the Kindle, then the home page loaded (server log). |
| 2 | Session survives closing the browser and a reboot | |
| 3 | Home, Library, Reader pages fit 600 px with no sideways scroll | 2026-12-23: **Reader: pass** (screen capture, text wraps inside 600 px). A vertical scroll bar shows on the right. Home and Library not checked yet. |
| 4 | Next / Previous are easy to tap; page fill leaves no cut-off text | 2026-12-23: **Partial.** Buttons are about 50 px tall and half the width each. No cut-off text on the contents page, but about 110 px is left empty under the buttons. Pages load in under 40 ms. Tap feel not checked yet. |
| 5 | Tapping a passage opens the actions page | |
| 6 | "Explain simply" returns, or the Check again page refreshes by itself | |
| 7 | Settings → Hindi test page: Devanagari readable as text? as image? | |
| 8 | The Aviato Daily section pages and story pages | |
| 9 | Revision: Show answer, then Again / Hard / Good / Easy | |
| 10 | Upload from phone browser on the same Wi-Fi | |
| 11 | Ghosting acceptable (full refresh every few pages) | |
| 12 | KOReader plugin: Ask Aviato from a highlight (Stage B) | |
