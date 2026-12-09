import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs the real stack (API + worker + web) against the *test* database and a
 * dedicated SQS queue, on separate ports, so it never touches dev data.
 */
const env = {
  DATABASE_URL: 'postgres://clientflow:clientflow@localhost:5433/clientflow_test',
  SQS_QUEUE_URL: 'http://sqs.us-east-1.localhost.localstack.cloud:4566/000000000000/doc-processing-e2e',
  API_PORT: '4100',
  WEB_PORT: '5174',
  // Deterministic and free: never call a real model from E2E, even if a key is in .env.
  WORKER_EXTRACTOR: 'stub',
  MOCK_CRM_PORT: '4600',
  CRM_BASE_URL: 'http://127.0.0.1:4600',
};
const root = '../..';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  globalSetup: './e2e/global-setup.ts',
  // Full Chromium in new headless mode, as in playwright.demo.config.ts. The default headless
  // shell never reported the sign-in button as stable on macOS, so every desktop test timed out.
  use: { baseURL: 'http://localhost:5174', channel: 'chromium', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
  ],
  webServer: [
    { command: 'npm run start -w @clientflow/api', cwd: root, env, url: 'http://127.0.0.1:4100/api/health', reuseExistingServer: false },
    { command: 'npm run start -w @clientflow/mock-crm', cwd: root, env, url: 'http://127.0.0.1:4600/health', reuseExistingServer: false },
    { command: 'npm run start -w @clientflow/worker', cwd: root, env, wait: { stdout: /Worker started/ }, reuseExistingServer: false },
    { command: 'npx vite', env, url: 'http://localhost:5174', reuseExistingServer: false },
  ],
});
