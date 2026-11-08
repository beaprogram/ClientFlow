import { loadEnv } from '../packages/db/src/env.js';
import { runMigrations } from '../packages/db/src/migrate.js';

export default async function setup() {
  loadEnv();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
  await runMigrations(url);
}
