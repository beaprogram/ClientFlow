import postgres from 'postgres';
import { loadEnv } from '@clientflow/db';
import { buildMockCrm } from './server.js';

loadEnv();
const port = Number(process.env.MOCK_CRM_PORT ?? 4500);
const sql = postgres(process.env.DATABASE_URL!, { max: 5, onnotice: () => {} });
const rate = (k: string) => Number(process.env[k] ?? 0) || 0;

const app = await buildMockCrm(
  {
    sql,
    apiKey: process.env.CRM_API_KEY ?? 'dev-crm-key',
    failureRate: rate('MOCK_CRM_FAILURE_RATE'),
    timeoutRate: rate('MOCK_CRM_TIMEOUT_RATE'),
    latencyMs: rate('MOCK_CRM_LATENCY_MS'),
    adminToken: process.env.MOCK_CRM_ADMIN_TOKEN || undefined,
  },
  { logger: { level: 'info' } },
);

const shutdown = async () => {
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
await app.listen({ port, host: '127.0.0.1' });
