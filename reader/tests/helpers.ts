// Test helpers: an app on a throwaway data directory, mock AI providers that
// record every prompt, and fixture import.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import type { Provider, ChatRequest } from '../src/ai/providers.js';
import { createPin } from '../src/auth/auth.js';
import { importBook } from '../src/library/import.js';

export const FIXTURES = path.resolve(import.meta.dirname, '..', 'fixtures');

export interface MockProvider extends Provider {
  calls: ChatRequest[];
}

// A local mock model. `respond` decides the reply; every request is recorded.
export function mockProvider(respond: (req: ChatRequest) => string, name = 'mock'): MockProvider {
  const calls: ChatRequest[] = [];
  return {
    name,
    isLocal: true,
    priceIn: 0,
    priceOut: 0,
    maxConcurrent: 1,
    calls,
    async chat(_model, req) {
      calls.push(req);
      const text = respond(req);
      return { text, inputTokens: Math.ceil((req.system.length + req.user.length) / 4), outputTokens: Math.ceil(text.length / 4) };
    },
    async health() {
      return { ok: true, detail: 'mock' };
    },
  };
}

export async function makeApp(opts: { provider?: MockProvider; env?: Record<string, string> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aviato-test-'));
  const env: Record<string, string> = {
    DATA_DIR: dir,
    DISABLE_SCHEDULER: 'true',
    LOG_LEVEL: 'silent',
    AI_SYNC_WAIT_MS: '5000',
    AI_MAX_RETRIES: '0',
    OLLAMA_BASE_URL: '',
    OPENAI_COMPAT_BASE_URL: '',
    ANTHROPIC_API_KEY: '',
    AI_ROUTE_DEFAULT: opts.provider ? `${opts.provider.name}:test-model` : '',
    ...opts.env,
  };
  const built = await buildApp({ env, providers: opts.provider ? [opts.provider] : [], logger: false });
  const cleanup = async () => {
    await built.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { ...built, dir, cleanup };
}

export async function importFixture(built: Awaited<ReturnType<typeof makeApp>>, file: string) {
  const data = fs.readFileSync(path.join(FIXTURES, 'books', file));
  return importBook(built.ctx.db, built.cfg, { filename: file, data, permissionConfirmed: true });
}

// Pair a "browser" device and return its session cookie header.
export async function pairBrowser(built: Awaited<ReturnType<typeof makeApp>>) {
  const pin = createPin(built.ctx.db);
  const res = await built.app.inject({ method: 'POST', url: '/pair', payload: { pin, name: 'Test Kindle' } });
  const set = res.headers['set-cookie'];
  const cookie = (Array.isArray(set) ? set[0] : set ?? '').split(';')[0];
  if (!cookie) throw new Error(`pairing failed: ${res.statusCode}`);
  return cookie;
}

export const SECRETS = ['marisol', 'smuggler', 'vexhollow', 'quicksilver', 'calderwick', 'mirror key', 'hidden room'];
export const containsSecret = (s: string) => SECRETS.filter((w) => s.toLowerCase().includes(w));
