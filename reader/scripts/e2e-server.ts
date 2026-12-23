// Starts a throwaway server for Playwright: temp data dir, demo books, and a
// pairing PIN written to a file the test reads. Never used in production.
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { createPin } from '../src/auth/auth.js';
import { importBook } from '../src/library/import.js';

const dir = process.env.E2E_DATA_DIR!;
fs.rmSync(dir, { recursive: true, force: true });
const { app, ctx, cfg } = await buildApp({ env: { DATA_DIR: dir, DISABLE_SCHEDULER: 'true', LOG_LEVEL: 'warn', AI_ROUTE_DEFAULT: '', OLLAMA_BASE_URL: '' } });
const books = path.resolve(import.meta.dirname, '..', 'fixtures', 'books');
for (const f of ['the-salt-clockmaker.txt', 'pocket-economics.md']) {
  await importBook(ctx.db, cfg, { filename: f, data: fs.readFileSync(path.join(books, f)), permissionConfirmed: true });
}
fs.writeFileSync(path.join(dir, 'e2e-pin.txt'), createPin(ctx.db));
ctx.jobs.start();
await app.listen({ port: 8099, host: '127.0.0.1' });
