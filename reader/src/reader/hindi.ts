// Optional CPU-only translation on Aviato. Never send selected text in process
// arguments, a URL, the environment or a diagnostic message.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from '../config.js';
import { AiUnavailable } from '../ai/service.js';
import { hasDevanagari } from '../lib/text.js';

export const HINDI_MODEL = 'argos-en-hi-1.1';
const python = '/opt/hindi/.venv/bin/python';
const script = path.join(APP_ROOT, 'scripts', 'hindi.py');

export function hindiReady() {
  return [python, script, '/opt/hindi/en_hi/sentencepiece.model', '/opt/hindi/en_hi/model/model.bin'].every(existsSync);
}

// context: the selected passage, read only for gender clues, never translated.
function runWorker(text: string, context: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new AiUnavailable('Hindi translation failed. Try a shorter passage or choose English.'));
    const worker = execFile(python, ['-I', script], { timeout: 30000, maxBuffer: 128 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (error || !hasDevanagari(stdout)) return fail();
      resolve(stdout.trim());
    });
    worker.stdin!.on('error', fail);
    worker.stdin!.end(JSON.stringify({ text, context }), 'utf8');
  });
}

// A worker loads its own model. Keep memory bounded even when several readers ask.
let pending = Promise.resolve();
export function translateHindi(text: string, context = '') {
  const work = pending.then(() => runWorker(text, context));
  pending = work.then(() => undefined, () => undefined);
  return work;
}
