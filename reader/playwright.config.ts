import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

process.env.E2E_DATA_DIR ??= path.join(os.tmpdir(), 'aviato-e2e');

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:8099',
    // The Kindle 8th gen screen, with JavaScript off: every flow must still work.
    viewport: { width: 600, height: 800 },
    javaScriptEnabled: false,
    // Uses the installed Google Chrome (no browser download). Override with PW_CHANNEL=chromium.
    channel: process.env.PW_CHANNEL ?? 'chrome',
  },
  webServer: {
    command: 'npx tsx scripts/e2e-server.ts',
    url: 'http://127.0.0.1:8099/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
