import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    // Generous limits: the suite starts real processes and also runs on
    // shared CI machines (Linux, macOS, Windows).
    testTimeout: 40_000,
    expect: { poll: { timeout: 5_000 } },
  },
});
