# 7. Extras

Run these from `kindle-companion/dashboard`. Restart KOReader after each one.

## Sleep screens

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/screensavers ../sleep-screens/space/*.png
```

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/koreader/patches ../sleep-screens/2-sleep-screen-once.lua
```

The second file turns the pictures on, then deletes itself.

**Your own pictures:** the scripts need Pillow, and `make_space.py` also needs NumPy.

```bash
cd ../sleep-screens && python3 -m venv .venv && .venv/bin/pip install pillow numpy
```

```bash
.venv/bin/python prepare_image.py my-picture.png ~/Pictures/photo.jpg
```

The result is in `sleep-screens/custom/`. For a Kindle with a sharper screen, change `W` and `H` at the top of the script.

## Sleep when idle

The dashboard normally keeps the Kindle awake. This patch lets it sleep after 10 minutes without a touch, in books and on the dashboard. It saves battery.

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/koreader/patches kindle/patches/2-kindle-idle-sleep.lua
```

- Press the power button to wake it. The dashboard does not refresh while the Kindle sleeps.
- To change the time: gear > **Device** > **Autosuspend timeout**.
- A Kindle in USB drive mode does not sleep. Eject it from the computer first.
- To undo it, delete the file from `koreader/patches`, restart KOReader and set the timeout you want.

Tested on a Kindle 8th gen.

## Web browser

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> ../web-browser/webbrowser.koplugin
```

- It works with DuckDuckGo at once, but DuckDuckGo often blocks the Kindle.
- A free [Tavily](https://app.tavily.com) key is more reliable. Save it on the Kindle as `koreader/settings/webbrowser_tavily.key`. On a Mac, `mac-tools/Set Kindle search key.command` does that.
- Pages are cleaned up by [r.jina.ai](https://jina.ai/reader), so Jina sees the addresses you open. To avoid that, set `render_type = "cre"` in `webbrowser_configuration.lua`.

## Dictionary

KOReader has its own. Search > Settings > Dictionary settings > **Download dictionaries**. Then hold a word in a book.
