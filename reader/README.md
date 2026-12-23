# Aviato Reader

An AI reading companion you run on your own computer. It works in KOReader through a plugin, and in the Kindle's own web browser. "Aviato" is the name of the author's home server: read it as "your computer".

To set it up with the dashboard, follow [guide 5](../docs/5-ai-reader.md).

- **Read** EPUB, TXT, Markdown and text PDFs in the Kindle browser, with progress, bookmarks, highlights, notes, search and stats.
- **Ask AI while reading**: tap a passage → Explain simply, Hindi, Hinglish, real-life example, define words, summarise, translate, or ask a question → Back to book.
- **Spoiler-free book memory**: questions are answered only from what you have read.
- **The Aviato Daily**: a personal newspaper built overnight from real RSS feeds, ready by 6 AM, in 5-minute, 15-minute and deep modes (HTML, EPUB, TXT; AZW3 optional).
- **Daily revision**: FSRS flashcards (Again / Hard / Good / Easy), 10 cards a day by default, Anki export.
- **KOReader plugin**: the same features inside KOReader.

Everything runs on your LAN. The Kindle never sees an API key. Book text stays on your computer unless you explicitly allow an external model.

## Quick start (development)

```bash
npm ci
```

```bash
npm run dev
```

Open http://localhost:8080. The log prints a 6-digit pairing PIN on first start. Without AI settings everything works in clearly labelled demo mode.

Load the synthetic demo books:

```bash
npm run cli -- seed-demo
```

## Run it with Docker (Linux)

```bash
cp .env.example .env && mkdir -p data && docker compose up -d --build
```

- It listens on port 8080 with host networking, so it can reach Ollama on 127.0.0.1.
- `data/` holds the database, books, backups and editions.
- Books in `~/kindle-library` are mounted read-only and imported every 6 hours, or at once from Admin → Library → Scan now.

Get a pairing PIN:

```bash
docker compose exec aviato-reader node dist/src/cli.js pair
```

On the Kindle open `http://<server-ip>:8080/pair`, enter the PIN, then bookmark the home page. Admin pages (upload books, feeds, AI, devices, backups, Kindle preview) are at `/admin` from any paired browser.

## AI providers

Set in `.env` (see `.env.example`):

| Provider | Setting | Notes |
|---|---|---|
| Ollama (local) | `OLLAMA_BASE_URL`, `AI_ROUTE_DEFAULT=ollama:qwen2.5:3b` | The default. Without a graphics card: 10–40 s per answer. |
| LiteLLM / OpenAI-compatible | `OPENAI_COMPAT_BASE_URL`, `OPENAI_COMPAT_API_KEY` | Treated as external unless `OPENAI_COMPAT_IS_LOCAL=true`. |
| Anthropic | `ANTHROPIC_API_KEY` | External. |
| Your own Claude login | `CLAUDE_BRIDGE_URL`, `CLAUDE_BRIDGE_TOKEN`, `AI_ROUTE_DEFAULT=claude:sonnet` | External. Personal use only, through `scripts/claude-bridge.py`. |
| Demo | no route | Extractive answers, always labelled "Demo". |

Routes can differ per task (`AI_ROUTE_EXPLAIN`, `AI_ROUTE_NEWSPAPER`, …). Book text goes to an external provider only with `AI_ALLOW_EXTERNAL_BOOK_CONTENT=true`. A daily budget (`AI_DAILY_BUDGET_USD`) switches external calls off for the rest of the day. Check routes and connectivity:

```bash
npm run cli -- ai-check
```

## Commands

`npm run cli -- <command>`: `pair`, `devices`, `import FILE --own`, `seed-demo`, `fetch-news`, `newspaper [date]`, `ai-check`, `backup`, `backups`, `restore NAME`, `export`.

## Tests

```bash
npm test
```

```bash
npm run test:e2e
```

Unit and integration tests (Vitest) cover parsers, DRM rejection, spoiler leakage, FSRS, the newspaper pipeline, prompt injection, jobs, pairing, CSRF and every Kindle page. The Playwright test runs the full Kindle flow at 600×800 with JavaScript disabled in the installed Chrome.

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): modules, data model, spoiler safety, security.
- [KINDLE_COMPATIBILITY.md](KINDLE_COMPATIBILITY.md): rules followed and the physical-device checklist.
- [docs/KOREADER.md](docs/KOREADER.md): plugin install and use.

## Limits

- Only DRM-free books you own or have permission to use. DRM-protected EPUBs are rejected, never decrypted.
- The browser pages are only partly checked on a real Kindle. See [KINDLE_COMPATIBILITY.md](KINDLE_COMPATIBILITY.md).
- Prompts, feeds and Hindi support were made for a reader in India. Set `READER_COUNTRY` and `READER_TIMEZONE`, and change the feeds in Admin.
