import { defineConfig } from '@playwright/test';

/** Records the captioned product walkthrough against the running dev stack (npm run dev + npm run demo:seed -- --reset). */
export default defineConfig({
  testDir: './demo',
  timeout: 300_000,
  workers: 1,
  outputDir: './demo/.output',
  use: {
    baseURL: 'http://localhost:5173',
    // Full Chromium (not the headless shell) so the built-in PDF viewer renders documents.
    channel: 'chromium',
    viewport: { width: 1280, height: 800 },
    video: { mode: 'on', size: { width: 1280, height: 800 } },
    launchOptions: { slowMo: 120 },
  },
});
