import { defineConfig } from 'drizzle-kit';

// `generate` only diffs the schema against existing migrations; no DB connection needed.
// Migrations are applied by src/migrate.ts.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './src/migrations',
});
