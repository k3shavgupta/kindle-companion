# Kindle Companion

Turn an old jailbroken Kindle into a tappable dashboard and an AI reading companion. It runs from your own computer. No subscription.

![A Kindle on its side showing the habits screen, and a Kindle upright showing a sleep screen](docs/img/hero.png)

**New here? Follow the [step-by-step guide with pictures](docs/step-by-step.md).**

| Today | Habits | To-do |
| --- | --- | --- |
| ![Today](docs/img/today.png) | ![Habits](docs/img/habits.png) | ![To-do](docs/img/todo.png) |
| **Weather** | **Books** | **AI Reader** |
| ![Weather](docs/img/weather.png) | ![Books](docs/img/books.png) | ![AI Reader](docs/img/reader.png) |

*Real screens with example data. The Kindles at the top are drawn.*

## What you get

- **Dashboard:** tasks, habits, weather, calendar, quotes, lyrics, news. Tap to tick things off on the Kindle.
- **Books:** your own library on your computer. Tap a title and it downloads to the Kindle.
- **AI Reader:** explain a page or a word, ask about a book without spoilers, flashcards, and a morning newspaper made from RSS feeds.
- **Extras:** sleep screens, sleep when idle, a web browser for KOReader, and access away from home.

Each part is optional. Start with the dashboard.

## What you need

- A Kindle that can be jailbroken. Check yours in [step 1](docs/1-jailbreak-and-koreader.md).
- A Mac, a Linux computer or a Raspberry Pi that stays on, on the same Wi-Fi. On Windows, use WSL.
- Python 3.9 or newer. The AI Reader also needs Docker or Node 22.

Built and used on a Kindle 8th gen (600×800). Other models should work but have not been tested here. Please [open an issue](https://github.com/k3shavgupta/kindle-companion/issues) with your results.

## Quick start

```bash
git clone https://github.com/k3shavgupta/kindle-companion.git
```

```bash
cd kindle-companion/dashboard && python3 scripts/start_server.py
```

Then follow the [step-by-step guide](docs/step-by-step.md). For more detail on one part:

1. [Jailbreak and install KOReader](docs/1-jailbreak-and-koreader.md)
2. [Set up the dashboard](docs/2-dashboard.md)
3. [Use the dashboard](docs/3-using-the-dashboard.md)
4. [Add your books](docs/4-books.md)
5. [Add the AI Reader](docs/5-ai-reader.md)
6. [Use it away from home](docs/6-away-from-home.md)
7. [Sleep screens, sleep when idle, web browser, dictionary](docs/7-extras.md)
8. [Fix problems](docs/8-troubleshooting.md)

**Prefer to be guided?** Open this folder in [Claude Code](https://claude.com/claude-code) and say "Set up my Kindle". It follows the [skill](.claude/skills/kindle-companion/SKILL.md) in this repo and does the computer side for you.

## Folders

| Folder | What it is |
| --- | --- |
| `dashboard/` | Dashboard server (Python) and its KOReader plugin |
| `reader/` | Aviato Reader: the AI reading app (Node) and its KOReader plugin |
| `travel-mode/` | Tailscale on the Kindle, only while KOReader is open |
| `sleep-screens/` | Five drawings, and scripts to make your own |
| `web-browser/` | Web browser plugin for KOReader (GPL-3.0) |
| `mac-tools/` | Apple Books sync and search-key helper for macOS |

"Aviato" in the code and on some screens is just the name of the author's home server. Read it as "your computer".

## Before you start

- Jailbreaking is at your own risk and may affect your warranty.
- Keep the servers on your home network or Tailscale. Do not open their ports to the internet.
- Your Studio link, `config.json` and `.env` hold keys. Do not share them. Git already ignores the files.
- Only use books you own. Books with DRM are refused, never unlocked.
- AI answers can be wrong. Book text stays on your computer unless you [turn on an outside AI](docs/5-ai-reader.md#choose-an-ai).

## Tests

```bash
cd dashboard && python3 -m unittest discover -s tests
```

```bash
cd reader && npm ci && npm test
```

## License

MIT, except the web browser plugin, which is GPL-3.0. The dashboard builds on [kairothq/kindle-trmnl](https://github.com/kairothq/kindle-trmnl) by Divy Kairoth and TRMNL's [KOReader plugin](https://github.com/usetrmnl/trmnl-koreader). Full list in [NOTICE.md](NOTICE.md).
