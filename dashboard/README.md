# Dashboard

The server (Python and Pillow) draws the e-ink screens and handles taps. The Kindle side is a KOReader plugin.

Setup: [guide 2](../docs/2-dashboard.md). Daily use: [guide 3](../docs/3-using-the-dashboard.md).

| Path | What it is |
| --- | --- |
| `server/server.py` | Draws the screens, answers the Kindle, serves the studio |
| `server/studio.html` | The settings page: screens, habits, tasks, photos, controls |
| `server/library.py` | Book list and downloads for the Books screen |
| `server/reader_bridge.py` | Passes AI requests from the Kindle to Aviato Reader |
| `kindle/trmnl.koplugin/` | The KOReader plugin |
| `kindle/patches/` | Optional: [sleep when idle](../docs/7-extras.md#sleep-when-idle) |
| `scripts/` | Jailbreak picker, server starter, Kindle installer, add books, connect the AI Reader |
| `catalog/` | Lists of TRMNL plugins and LaraPaper recipes, for ideas |
| `tests/` | Python tests, and Lua tests for the plugin |

`apikey.txt` holds only a placeholder. The installer puts your real key on the Kindle, not in this folder.

## Optional locks

The server drops every address that is not on a private network or Tailscale. To be stricter, add these to `server/config.json`:

- `"listeners": {"192.168.1.10": "192.168.1.0/24"}`: listen on one address, for one network.
- `"reader_ip"` and `"studio_ip"`: accept AI requests only from this Kindle address, to this server address.

## Credits

Based on [kairothq/kindle-trmnl](https://github.com/kairothq/kindle-trmnl) by Divy Kairoth (MIT), which builds on TRMNL's [KOReader plugin](https://github.com/usetrmnl/trmnl-koreader) (MIT). The original works on its own if you want only the dashboard.
