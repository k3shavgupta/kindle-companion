# 5. Add the AI Reader

Optional. [Set up the dashboard](2-dashboard.md) first and run this on the same computer.

## Start it

**Linux with Docker:**

```bash
cd kindle-companion/reader && cp .env.example .env && mkdir -p data && docker compose up -d --build
```

**macOS, or Linux without Docker** (Node 22 or newer):

```bash
cd kindle-companion/reader && cp .env.example .env && npm ci && npm run build
```

```bash
node --env-file=.env dist/src/server.js
```

This second way stops when you close the terminal.

Settings are in `.env`. Restart the reader after you change them:

- `READER_TIMEZONE` and `READER_COUNTRY`: where you live. The defaults are for India.
- `LIBRARY_DIR`: only without Docker. The full path to your `kindle-library` folder.

## Choose an AI

| Option | Set in `.env` | Book text leaves your computer? |
| --- | --- | --- |
| [Ollama](https://ollama.com) on this computer | Nothing. Run `ollama pull qwen2.5:3b` | No |
| Anthropic API key | `ANTHROPIC_API_KEY`, `AI_ROUTE_DEFAULT=anthropic:<model>` | Yes |
| Any OpenAI-compatible server | `OPENAI_COMPAT_*`, `AI_ROUTE_DEFAULT=<label>:<model>` | Yes, unless it is local |
| Your own Claude login | See below | Yes |
| None | `AI_ROUTE_DEFAULT=` | No. Answers are labelled "Demo" |

The app sends book text to an outside AI only when `AI_ALLOW_EXTERNAL_BOOK_CONTENT=true`.

**Your own Claude login** (Linux, personal use only) needs the [Claude Code](https://claude.com/claude-code) command line, signed in. It also turns on **Ask Claude** and **Opportunities**. The steps are at the top of [`claude-bridge.service`](../reader/scripts/claude-bridge.service). Put the same long random token in `~/.config/claude-bridge.env` and in `.env`, then set `CLAUDE_BRIDGE_URL=http://127.0.0.1:8091` and `AI_ROUTE_DEFAULT=claude:sonnet`.

## Connect the Kindle

1. Get a PIN from the `reader` folder. With Docker:

```bash
docker compose exec aviato-reader node dist/src/cli.js pair
```

Without Docker:

```bash
npm run cli -- pair
```

2. Give the PIN to the dashboard:

```bash
cd ../dashboard && python3 scripts/connect_reader.py <pin>
```

3. Send the plugin to the Kindle, then restart KOReader:

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> ../reader/koreader/aviato.koplugin
```

## Use it

| Do this | To |
| --- | --- |
| Hold the bottom-right corner of a book | Ask about this page (set this up once, below) |
| Hold a word, then **Explain here** | Explain it in this sentence |
| Select text, then **Ask Aviato** | Explain, translate, or ask |
| Dashboard > **AI Reader** | Book memory, the Daily, revision, Ask Claude |

**Set up the corner:** with a book open, go to gear > **Taps and gestures** > **Gestures in reader** > **Long-press on corner** > **Bottom right**. Under **Reader**, tick **Aviato: Ask AI about this page**. You can also use Tools > Aviato Reader.

- **Book memory** answers only from pages you have read.
- **Ask my library** searches all your books, unread pages too.
- **The Aviato Daily** is built overnight and ready by 6 AM. The feeds lean towards India. Change them in the admin page.
- **Automatic flashcards** sends finished pages and new highlights to your computer. Turn it off in Tools > Aviato Reader.

The admin page is at `http://<server-ip>:8080/admin`. Pair your browser first at `/pair` with a new PIN.

![The Devices page, with a Create pairing PIN button](img/reader-pin.png)

More: [plugin details](../reader/docs/KOREADER.md), [how it works](../reader/ARCHITECTURE.md).
