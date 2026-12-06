import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.property.test.ts'],
    exclude: [...configDefaults.exclude, 'tests/e2e/**'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      thresholds: {
        statements: 82,
        branches: 70,
        'src/a2a/dispatcher.ts': { statements: 85 },
        'src/core/engine.ts': { statements: 85 },
        'src/core/invocation-runtime.ts': { statements: 85 },
        'src/core/task-manager.ts': { statements: 85 },
      },
    },
  },
});
