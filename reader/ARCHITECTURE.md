# Architecture

A modular monolith: one Node.js (TypeScript, strict) process with Fastify, SQLite (Drizzle + FTS5), a persistent job queue and a minute scheduler. No vector database: FTS5 + BM25 restricted to read passages was enough for single books (measure before adding one).

```
Kindle browser ──HTML forms──▶ Fastify ──▶ library / reader / memory / news / revision
KOReader plugin ──JSON+Bearer─▶   │              │
Mac browser (admin) ───────────▶  │              ▼
                                  │         AiService ──▶ Ollama | LiteLLM | Anthropic | demo
                                  ▼
                       SQLite (WAL) + data/books, data/editions, data/backups
                                  ▲
                       JobQueue (scheduled_jobs) ◀── scheduler (every minute)
```

## Modules (`src/`)

| Folder | Responsibility |
|---|---|
| `config.ts` | Zod-validated environment with safe defaults (demo mode without `.env`). |
| `db/` | Schema, migrations, FTS5 table `passages_fts` kept in sync by triggers. |
| `library/` | EPUB 2/3, TXT, Markdown, PDF (+ optional Tesseract OCR) parsers; import, dedupe by SHA-256; pagination, progress, sessions, stats; Kindle clippings import. |
| `reader/ask.ts` | Passage actions. Context = selected passage + earlier passages of the same chapter + title, chapter, progress. Nothing after the selection. |
| `memory/` | Spoiler-safe retrieval, per-chapter memory build, versioned snapshots, book Q&A, leak guard. |
| `news/` | RSS/Atom fetch, cleaning, clustering, ranking, grounded summaries, editions and exports. |
| `revision/` | FSRS (ts-fsrs) cards, daily queue, quiz, Anki export, nightly card generation. |
| `ai/` | Provider adapters, per-task routing, timeouts, retries, concurrency gate, budget, usage log, response cache, JSON validation. |
| `jobs/` | Persistent queue (retries with backoff, crash recovery, dedupe keys) and the scheduler. |
| `auth/` | PIN pairing, device tokens, CSRF origin check. |
| `ops/` | Backups (SQLite online backup + book files), restore, JSON export. |
| `web/kindle` | Server-rendered Kindle pages. `web/admin`: admin pages. `web/api`: JSON API for KOReader. |

## Data model highlights

- `passages(book_id, ordinal)` is the stable position unit. Ordinals never change after import; progress, highlights, notes, AI cache and memory all refer to them.
- `reading_progress.furthest_ordinal` is the **spoiler boundary**.
- `chapter_summaries` and `memory_snapshots` carry `upto_ordinal`: each row was derived only from passages ≤ that ordinal. Reads pick the newest row with `upto_ordinal ≤ boundary`, so moving the boundary back never exposes later memory.
- `ai_responses.cache_key` = hash of book, passage, boundary, language, action, detail, question and model route.
- All timestamps are epoch milliseconds; dates are shown in `READER_TIMEZONE`.

## Spoiler safety (defence in depth)

1. **Filter before rank**: FTS candidates are restricted to `ordinal ≤ boundary` in the same SQL statement; BM25 statistics come only from permitted passages.
2. **Memory build** only processes chapters whose last passage is ≤ boundary.
3. **Prompts** contain only permitted text and tell the model to ignore outside knowledge.
4. **Not reached**: if nothing permitted matches but unread text does (count only), the answer is "You haven't reached that part of the book yet."
5. **Leak guard**: model answers are blocked if they contain a distinctive word that appears only in unread text.
6. **Tests** (`tests/spoiler.test.ts`) use a synthetic novel whose secrets appear only in chapters 4–5, a deliberately leaky mock model, and check every boundary.

## Newspaper pipeline

Fetch (ETag/Last-Modified, size caps) → strip HTML → dedupe by canonical URL → cluster near-duplicates (Jaccard) → score (recency, source coverage, weights, feedback) → summarise with the model **only from article text** → grounding check (numbers and quotes must appear in the source, else fall back to feed text) → sections → HTML/EPUB/TXT files. Feed text is wrapped in `<<< >>>` and declared untrusted. Analysis sections are labelled as AI analysis and list the headlines they are based on. Demo mode copies feed text and says so.

## Security

- Made for a home network, not the internet; no analytics, no external scripts or CDNs.
- PIN pairing (6 digits, 10 minutes, single use, guess-limited); device tokens are random 256-bit values stored as SHA-256 hashes; HttpOnly cookie or Bearer header.
- Same-origin check on POSTs, `SameSite=Lax`, CSP with `script-src 'none'` on HTML, auto-escaping templates, uploads size-limited and parsed with zip-bomb limits; DRM EPUBs refused.
- Rate limits: global 300/min, pairing 5/min, AI 30/min.
- Provider keys only in the server environment; error messages never echo prompts.
