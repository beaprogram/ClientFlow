import postgres from 'postgres';
import { createDb } from '@clientflow/db';
import { ensureSchema } from '../../mock-crm/src/server.js';
import { sql } from '@clientflow/db/orm';
import { runMigrations } from '../../../packages/db/src/migrate.js';
import { seedUsers } from '../../../packages/db/src/seed.js';

export default async function globalSetup() {
  const url = 'postgres://clientflow:clientflow@localhost:5433/clientflow_test';
  await runMigrations(url);
  const { db, close } = createDb(url);
  await db.execute(sql`truncate table crm_deliveries, events, review_issues, extracted_fields, processing_jobs, documents, applications, sessions, users restart identity cascade`);
  await seedUsers(db);
  // The mock CRM server is already running (Playwright starts web servers before global setup),
  // so empty its tables rather than dropping them.
  const crmSql = postgres(url, { max: 1, onnotice: () => {} });
  await ensureSchema(crmSql);
  await crmSql`truncate mock_crm.idempotency_keys, mock_crm.clients`;
  await crmSql.end();
  await close();
  // No queue purge: SQS may also drop messages sent within 60s of a purge. Stale messages are
  // harmless — their jobs don't exist in the reset database, so the worker just acknowledges them.
}
