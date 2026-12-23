// Command line tools. Run with `npm run cli -- <command>` (or
// `docker compose exec aviato-reader node dist/src/cli.js <command>`).
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, APP_ROOT } from './config.js';
import { buildApp } from './app.js';
import { createPin, listDevices } from './auth/auth.js';
import { createBackup, listBackups, restoreBackup, exportData } from './ops/backup.js';
import { importBook } from './library/import.js';
import { scanLibrary } from './library/scan.js';
import { fetchAllSources, generateEdition, editionByDate } from './news/pipeline.js';
import { writeEditionFiles } from './news/export.js';
import { istDate } from './lib/time.js';
import { TASKS } from './ai/service.js';

const HELP = `Aviato Reader CLI

  pair                      Create a 6-digit pairing PIN (valid 10 minutes)
  devices                   List paired devices
  import FILE... --own      Import books (you confirm you own them or have permission)
  seed-demo                 Import the synthetic demo books from fixtures/books
  scan-library [--force]    Import new books from LIBRARY_DIR (read-only shared folder)
  fetch-news                Fetch all enabled news feeds now
  newspaper [YYYY-MM-DD]    Build an edition now (default: today)
  ai-check                  Show AI routes and test each configured provider
  backup                    Create a backup now
  backups                   List backups
  restore NAME              Restore a backup (stop the server first)
  export                    Write a JSON export of your personal data
`;

const [cmd, ...args] = process.argv.slice(2);

async function withApp<T>(fn: (c: Awaited<ReturnType<typeof buildApp>>) => Promise<T>) {
  const built = await buildApp({ logger: false });
  try {
    return await fn(built);
  } finally {
    await built.app.close();
  }
}

async function main() {
  switch (cmd) {
    case 'pair':
      return withApp(async ({ ctx, cfg }) => {
        console.log(`Pairing PIN: ${createPin(ctx.db)}  (valid 10 minutes)`);
        console.log(`Open http://<aviato-ip>:${cfg.PORT}/pair on the Kindle and enter it.`);
      });
    case 'devices':
      return withApp(async ({ ctx }) => {
        for (const d of listDevices(ctx.db)) console.log(`${d.id}\t${d.kind}\t${d.name}\tlast seen ${d.lastSeenAt ? new Date(d.lastSeenAt).toISOString() : 'never'}`);
      });
    case 'import': {
      const files = args.filter((a) => !a.startsWith('--'));
      if (!args.includes('--own')) throw new Error('Add --own to confirm you own these books or have permission to use them.');
      return withApp(async ({ ctx, cfg }) => {
        for (const f of files) {
          const res = await importBook(ctx.db, cfg, { filename: path.basename(f), data: fs.readFileSync(f), permissionConfirmed: true, ocr: args.includes('--ocr') });
          console.log(`${res.duplicate ? 'Already in library' : 'Imported'}: ${res.title} (#${res.bookId}, ${res.status})`);
        }
      });
    }
    case 'seed-demo':
      return withApp(async ({ ctx, cfg }) => {
        const dir = path.join(APP_ROOT, 'fixtures', 'books');
        for (const f of fs.readdirSync(dir).filter((n) => /\.(txt|md|epub|pdf)$/.test(n))) {
          const res = await importBook(ctx.db, cfg, { filename: f, data: fs.readFileSync(path.join(dir, f)), permissionConfirmed: true });
          console.log(`${res.duplicate ? 'Already in library' : 'Imported'}: ${res.title}`);
        }
      });
    case 'scan-library':
      return withApp(async ({ ctx, cfg }) => {
        if (!cfg.LIBRARY_DIR) throw new Error('Set LIBRARY_DIR first.');
        const r = await scanLibrary(ctx.db, cfg, { force: args.includes('--force') });
        console.log(`Found ${r.found}: ${r.imported} imported, ${r.duplicates} already in library, ${r.unchanged} unchanged, ${r.failed.length} failed`);
        for (const f of r.failed) console.log(`  failed: ${f.file}: ${f.reason}`);
      });
    case 'fetch-news':
      return withApp(async ({ ctx, cfg }) => {
        const r = await fetchAllSources(ctx.db, cfg);
        console.log(JSON.stringify(r, null, 2));
      });
    case 'newspaper':
      return withApp(async ({ ctx, cfg }) => {
        const date = args[0] ?? istDate();
        await fetchAllSources(ctx.db, cfg);
        await generateEdition(ctx.db, ctx.ai, cfg, { date });
        const ed = editionByDate(ctx.db, date);
        if (!ed) throw new Error('No edition was produced.');
        for (const mode of ['5', '15', 'deep'] as const) writeEditionFiles(cfg.editionsDir, ed, mode);
        console.log(`Edition ${date}: ${ed.edition.status}${ed.edition.isDemo ? ' (demo, no AI)' : ''}, ${ed.sections.length} sections. Files in ${cfg.editionsDir}`);
      });
    case 'ai-check':
      return withApp(async ({ ctx }) => {
        console.log('Routes:');
        for (const r of ctx.ai.routesSummary()) console.log(`  ${r.task.padEnd(11)} ${r.spec.padEnd(28)} ${r.demo ? `DEMO (${r.reason})` : r.local ? 'local' : 'external'}`);
        console.log('Providers:');
        for (const h of await ctx.ai.health()) console.log(`  ${h.name.padEnd(10)} ${h.ok ? 'ok ' : 'FAIL'} ${h.local ? 'local' : 'external'}  ${h.detail}`);
        for (const t of TASKS) {
          const route = ctx.ai.route(t, { bookContent: false });
          if (route.demo) continue;
          const started = Date.now();
          try {
            const res = await ctx.ai.call(route, { system: 'Reply with one word.', user: 'Say OK.', maxTokens: 8 });
            console.log(`  test ${t}: "${res.text.trim().slice(0, 30)}" in ${Date.now() - started} ms via ${res.provider}:${res.model}`);
          } catch (e) {
            console.log(`  test ${t}: FAILED ${(e as Error).message}`);
          }
          break; // one live call is enough to prove connectivity
        }
      });
    case 'backup':
      return withApp(async ({ ctx, cfg }) => {
        const b = await createBackup(ctx.sqlite, cfg, 'cli');
        console.log(`Backup created: ${b.dir}`);
      });
    case 'backups': {
      const cfg = loadConfig();
      for (const b of listBackups(cfg)) console.log(`${b.name}\t${Math.round(b.bytes / 1024)} KB`);
      return;
    }
    case 'restore': {
      if (!args[0]) throw new Error('Give a backup name (see "backups").');
      const cfg = loadConfig();
      console.log(restoreBackup(cfg, args[0]));
      return;
    }
    case 'export':
      return withApp(async ({ ctx, cfg }) => console.log(`Export written: ${exportData(ctx.db, cfg)}`));
    default:
      console.log(HELP);
      if (cmd && cmd !== 'help') process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
