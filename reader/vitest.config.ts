import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Each test file builds its own app with a temporary data directory
    pool: 'forks',
    testTimeout: 30000,
  },
});
