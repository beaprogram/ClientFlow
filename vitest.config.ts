import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/api/test/**/*.test.ts', 'apps/worker/test/**/*.test.ts', 'apps/mock-crm/test/**/*.test.ts', 'apps/web/test/**/*.test.ts', 'eval/**/*.test.ts'],
    // Integration tests share one test database; run files serially.
    fileParallelism: false,
    globalSetup: ['./scripts/test-global-setup.ts'],
    testTimeout: 20000,
  },
});
