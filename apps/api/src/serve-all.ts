/**
 * All-in-one production server for free hosting (one Render web service):
 *   - the API, plus the built React app on the same origin (first-party session cookie)
 *   - the worker loops (document processing via QUEUE_DRIVER, CRM delivery)
 *   - the mock CRM on an internal port, reachable publicly only under /mock-crm with
 *     its own credentials (API key for /v1, admin token for /__admin)
 * The local and AWS setups keep running these as separate processes.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import pino from 'pino';
import postgres from 'postgres';
import { createDb, loadEnv } from '@clientflow/db';
import { buildMockCrm } from '../../mock-crm/src/server.js';
import { startWorker } from '../../worker/src/runtime.js';
import { loadConfig } from './config.js';
import { buildServer } from './server.js';
import { sweepUnsentJobs } from './services/processing.js';
import { createPgQueue, createSqsQueue } from './services/queue.js';
import { createS3Storage } from './services/storage.js';

loadEnv();
const config = loadConfig();
const log = pino({ level: 'info' });
const { db, close } = createDb(config.DATABASE_URL);
const storage = createS3Storage({ bucket: config.S3_BUCKET, region: config.AWS_REGION, endpoint: config.AWS_ENDPOINT_URL });
const queue =
  config.QUEUE_DRIVER === 'postgres'
    ? createPgQueue()
    : createSqsQueue({ queueUrl: config.SQS_QUEUE_URL!, region: config.AWS_REGION, endpoint: config.AWS_ENDPOINT_URL });

// ---- Mock CRM (internal port) ----
const crmPort = Number(process.env.MOCK_CRM_PORT ?? 4500);
const crmSql = postgres(config.DATABASE_URL, { max: 3, onnotice: () => {} });
const crm = await buildMockCrm({
  sql: crmSql,
  apiKey: process.env.CRM_API_KEY ?? 'dev-crm-key',
  adminToken: process.env.MOCK_CRM_ADMIN_TOKEN || undefined,
});
await crm.listen({ port: crmPort, host: '127.0.0.1' });
// In all-in-one mode the built-in mock CRM *is* the CRM; never inherit another address.
process.env.CRM_BASE_URL = `http://127.0.0.1:${crmPort}`;

// ---- API + web ----
const app = await buildServer(
  { db, storage, queue, secureCookies: config.NODE_ENV === 'production' },
  { logger: { level: 'info' }, trustProxy: true },
);

// Public, credentialed pass-through to the mock CRM (for the demo seed and for inspecting records).
app.all('/mock-crm/*', async (req, reply) => {
  const path = req.url.replace(/^\/mock-crm/, '');
  const headers: Record<string, string> = {};
  for (const h of ['authorization', 'x-admin-token', 'content-type', 'idempotency-key']) {
    const v = req.headers[h];
    if (typeof v === 'string') headers[h] = v;
  }
  const res = await fetch(`http://127.0.0.1:${crmPort}${path}`, {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : JSON.stringify(req.body ?? {}),
  });
  reply.status(res.status).header('content-type', res.headers.get('content-type') ?? 'application/json');
  return reply.send(await res.text());
});

const webDist = fileURLToPath(new URL('../../web/dist/', import.meta.url));
if (existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist, wildcard: false });
  // Client-side routes (/apply, /ops/…) all load index.html.
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/mock-crm')) return reply.sendFile('index.html');
    return reply.status(404).send({ error: 'not_found', message: 'Not found.' });
  });
} else {
  log.warn({ webDist }, 'Web build not found; serving the API only (run npm run build:web)');
}

// ---- Worker ----
const worker = startWorker({ db, log: log.child({ name: 'worker' }) });
const sweeper =
  config.QUEUE_DRIVER === 'sqs'
    ? setInterval(() => void sweepUnsentJobs(db, queue).catch((err) => log.error({ err }, 'Sweeper failed')), 30_000)
    : undefined;

const shutdown = async () => {
  clearInterval(sweeper);
  worker.stop();
  await app.close();
  await crm.close();
  await worker.done;
  await crmSql.end({ timeout: 5 });
  await close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const port = config.PORT ?? config.API_PORT;
await app.listen({ port, host: config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' });
log.info({ port, queue: config.QUEUE_DRIVER }, 'ClientFlow all-in-one server ready');
