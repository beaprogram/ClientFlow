/**
 * Measures ClientFlow on the local stack and writes docs/performance.md + docs/perf-results.json.
 *
 *   npm run dev                      # in another terminal
 *   npm run bench                    # defaults: 1000 background apps, 10 s per endpoint, 30 pipeline apps
 *   npm run bench -- --apps=2000 --seconds=20 --concurrency=20 --pipeline=50
 *
 * All data it creates is synthetic (bench-*@clientflow.test) and is deleted afterwards.
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { hash } from '@node-rs/argon2';
import postgres from 'postgres';
import { loadEnv } from '../packages/db/src/env.js';
import { DEMO_PASSWORD } from '../packages/db/src/seed.js';

loadEnv();
const arg = (name: string, d: number) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? d);
const BG_APPS = arg('apps', 1000);
const SECONDS = arg('seconds', 10);
const CONCURRENCY = arg('concurrency', 10);
const PIPELINE = arg('pipeline', 30);
const API = `http://127.0.0.1:${process.env.API_PORT ?? 4000}/api`;
const sql = postgres(process.env.DATABASE_URL!, { max: 10, onnotice: () => {} });

// ---------------------------------------------------------------- helpers
const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]! : NaN);
const r1 = (n: number) => Math.round(n * 10) / 10;

async function login(email: string): Promise<string> {
  const res = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: DEMO_PASSWORD }) });
  if (!res.ok) throw new Error(`login ${email}: ${res.status}`);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

interface LoadResult { name: string; requests: number; errors: number; rps: number; p50: number; p95: number; p99: number; max: number; concurrency: number }

/** Closed-loop load: `concurrency` workers issue requests back-to-back for `seconds`. */
async function load(name: string, concurrency: number, seconds: number, fn: (i: number) => Promise<unknown>): Promise<LoadResult> {
  const latencies: number[] = [];
  let errors = 0;
  let i = 0;
  const end = performance.now() + seconds * 1000;
  // brief warm-up
  await Promise.all(Array.from({ length: concurrency }, () => fn(i++).catch(() => {})));
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (performance.now() < end) {
        const t = performance.now();
        try {
          await fn(i++);
          latencies.push(performance.now() - t);
        } catch {
          errors++;
        }
      }
    }),
  );
  const elapsed = (performance.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  const res = { name, requests: latencies.length, errors, rps: r1(latencies.length / elapsed), p50: r1(pct(latencies, 50)), p95: r1(pct(latencies, 95)), p99: r1(pct(latencies, 99)), max: r1(latencies.at(-1) ?? NaN), concurrency };
  console.log(`  ${name.padEnd(42)} ${String(res.rps).padStart(7)} req/s  p50 ${res.p50} ms  p95 ${res.p95} ms  p99 ${res.p99} ms  errors ${errors}`);
  return res;
}

// ---------------------------------------------------------------- setup
async function setup() {
  console.log(`Seeding ${BG_APPS} synthetic background applications and ${PIPELINE} bench clients…`);
  const passwordHash = await hash(DEMO_PASSWORD);
  const [bg] = await sql`insert into users (email, password_hash, role, name) values ('bench-bg@clientflow.test', ${passwordHash}, 'client', 'Bench Background') returning id`;
  const statuses = ['needs_review', 'needs_review', 'approved', 'awaiting_client', 'processing'];
  const rows = Array.from({ length: BG_APPS }, (_, n) => ({
    client_user_id: bg!.id,
    status: statuses[n % statuses.length],
    legal_name: `Bench Client ${String(n).padStart(4, '0')}`,
    email: `bench.client.${n}@example.com`,
    phone: '+1 555 555 0100',
    date_of_birth: '1990-01-01',
    address_line1: `${n} Benchmark Way`,
    city: 'Testville',
    region: 'OR',
    postal_code: '97000',
    country: 'United States',
    submitted_at: new Date(Date.now() - n * 60_000),
  }));
  for (let k = 0; k < rows.length; k += 500) await sql`insert into applications ${sql(rows.slice(k, k + 500))}`;
  // Give some of them open issues so the dashboard's per-row counts do real work.
  await sql`insert into review_issues (application_id, code, severity, message)
            select id, 'address_mismatch', 'blocking', 'Synthetic benchmark issue' from applications
            where client_user_id = ${bg!.id} and status = 'needs_review'`;

  const pipelineUsers = Array.from({ length: PIPELINE }, (_, n) => ({ email: `bench-${n}@clientflow.test`, password_hash: passwordHash, role: 'client', name: `Bench Pipeline ${n}` }));
  if (pipelineUsers.length) await sql`insert into users ${sql(pipelineUsers)}`;
}

async function cleanup() {
  const ids = await sql`select a.id from applications a join users u on u.id = a.client_user_id where u.email like 'bench-%@clientflow.test'`;
  await sql`delete from mock_crm.idempotency_keys k using mock_crm.clients c where c.id = k.client_id and c.external_ref = any(${ids.map((r) => r.id)})`.catch(() => {});
  await sql`delete from mock_crm.clients where external_ref = any(${ids.map((r) => r.id)})`.catch(() => {});
  await sql`delete from applications where client_user_id in (select id from users where email like 'bench-%@clientflow.test')`;
  await sql`delete from users where email like 'bench-%@clientflow.test'`;
}

// ---------------------------------------------------------------- pipeline
async function pipeline() {
  if (!PIPELINE) return null;
  console.log(`\nPipeline: ${PIPELINE} concurrent submissions (S3 upload → SQS → worker → checks), then approval → CRM…`);
  const id = readFileSync(new URL('../samples/maya_id.pdf', import.meta.url));
  const poa = readFileSync(new URL('../samples/maya_poa.pdf', import.meta.url));
  const clients = await Promise.all(Array.from({ length: PIPELINE }, (_, n) => login(`bench-${n}@clientflow.test`)));
  const apps: string[] = [];
  for (const [n, cookie] of clients.entries()) {
    const app = await call(cookie, 'POST', '/applications');
    await call(cookie, 'PUT', `/applications/${app.id}`, { legalName: `Bench Pipeline ${n}`, email: `bench.p${n}@example.com`, phone: '+1 555 555 0101', dateOfBirth: '1990-01-01', addressLine1: '742 Evergreen Terrace', city: 'Springfield', region: 'OR', postalCode: '97403', country: 'United States' });
    for (const [kind, bytes, filename] of [['id_document', id, 'maya_id.pdf'], ['proof_of_address', poa, 'maya_poa.pdf']] as const) {
      const p = await call(cookie, 'POST', `/applications/${app.id}/documents`, { kind, filename, mime: 'application/pdf', size: bytes.length });
      const put = await fetch(p.uploadUrl, { method: 'PUT', headers: p.headers, body: bytes });
      if (!put.ok) throw new Error(`upload ${put.status}`);
      await call(cookie, 'POST', `/documents/${p.documentId}/complete`);
    }
    apps.push(app.id);
  }

  const submitLatency: number[] = [];
  const t0 = performance.now();
  await Promise.all(apps.map(async (appId, n) => {
    const t = performance.now();
    await call(clients[n]!, 'POST', `/applications/${appId}/submit`);
    submitLatency.push(performance.now() - t);
  }));
  // Wait for all to reach needs_review.
  for (;;) {
    const [{ n }] = (await sql`select count(*)::int as n from applications where id = any(${apps}) and status = 'needs_review'`) as unknown as [{ n: number }];
    if (n === apps.length) break;
    if (performance.now() - t0 > 180_000) throw new Error('pipeline timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
  const allReviewMs = performance.now() - t0;
  const reviewLat = (await sql`
    select extract(epoch from (e.created_at - a.submitted_at)) * 1000 as ms
    from applications a join events e on e.application_id = a.id
    where a.id = any(${apps}) and e.type = 'status_changed' and e.payload->>'to' = 'needs_review'`).map((r) => Number(r.ms)).sort((a, b) => a - b);
  const extractMs = (await sql`
    select (payload->>'durationMs')::numeric as ms from events
    where application_id = any(${apps}) and type = 'processing_completed'`).map((r) => Number(r.ms)).sort((a, b) => a - b);

  // Approve all, measure approval → delivered.
  const ops = await login('ops@clientflow.test');
  const t1 = performance.now();
  await Promise.all(apps.map((a) => call(ops, 'POST', `/applications/${a}/approve`)));
  for (;;) {
    const [{ n }] = (await sql`select count(*)::int as n from crm_deliveries where application_id = any(${apps}) and status = 'delivered'`) as unknown as [{ n: number }];
    if (n === apps.length) break;
    if (performance.now() - t1 > 180_000) throw new Error('delivery timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
  const allDeliveredMs = performance.now() - t1;
  const deliverLat = (await sql`
    select extract(epoch from (d.delivered_at - a.approved_at)) * 1000 as ms
    from crm_deliveries d join applications a on a.id = d.application_id where d.application_id = any(${apps})`).map((r) => Number(r.ms)).sort((a, b) => a - b);
  const [{ dup }] = (await sql`select count(*) - count(distinct external_ref) as dup from mock_crm.clients where external_ref = any(${apps})`) as unknown as [{ dup: number }];

  const stat = (xs: number[]) => ({ p50: r1(pct(xs, 50)), p95: r1(pct(xs, 95)), max: r1(xs.at(-1) ?? NaN) });
  const result = {
    applications: apps.length,
    submitRequestMs: stat(submitLatency.sort((a, b) => a - b)),
    submitToNeedsReviewMs: stat(reviewLat),
    extractionPerDocumentMs: stat(extractMs),
    allNeedsReviewWallMs: Math.round(allReviewMs),
    documentsPerSecond: r1((apps.length * 2) / (allReviewMs / 1000)),
    approvalToDeliveredMs: stat(deliverLat),
    allDeliveredWallMs: Math.round(allDeliveredMs),
    duplicateCrmClients: Number(dup),
  };
  console.log(result);
  return result;
}

// ---------------------------------------------------------------- main
async function main() {
  await fetch(`${API}/health`).catch(() => { throw new Error('Start the stack with "npm run dev" first.'); });
  await cleanup();
  await setup();
  try {
    const ops = await login('ops@clientflow.test');
    const [{ id: someApp }] = await sql`select a.id from applications a join users u on u.id = a.client_user_id where u.email = 'bench-bg@clientflow.test' and a.status = 'needs_review' limit 1`;
    const bench = await login('bench-0@clientflow.test');
    const draft = await call(bench, 'POST', '/applications');
    const [{ n: totalApps }] = (await sql`select count(*)::int as n from applications`) as unknown as [{ n: number }];

    console.log(`\nAPI latency (${CONCURRENCY} concurrent clients, ${SECONDS} s each, ${totalApps} applications in the database):`);
    const api = [
      await load('GET /api/health (baseline)', CONCURRENCY, SECONDS, () => call('', 'GET', '/health')),
      await load('GET /api/ops/applications (dashboard page)', CONCURRENCY, SECONDS, () => call(ops, 'GET', '/ops/applications?page=1&pageSize=25')),
      await load('GET /api/ops/applications?status=needs_review', CONCURRENCY, SECONDS, () => call(ops, 'GET', '/ops/applications?status=needs_review')),
      await load('GET /api/ops/applications?q=… (search)', CONCURRENCY, SECONDS, (i) => call(ops, 'GET', `/ops/applications?q=client%20${String(i % BG_APPS).padStart(4, '0')}`)),
      await load('GET /api/ops/applications/:id (review detail)', CONCURRENCY, SECONDS, () => call(ops, 'GET', `/ops/applications/${someApp}`)),
      await load('PUT /api/applications/:id (autosave)', CONCURRENCY, SECONDS, (i) => call(bench, 'PUT', `/applications/${draft.id}`, { city: `City ${i}` })),
      await load('POST /api/applications/:id/documents (presign)', CONCURRENCY, SECONDS, () => call(bench, 'POST', `/applications/${draft.id}/documents`, { kind: 'id_document', filename: 'x.pdf', mime: 'application/pdf', size: 1000 })),
      await load('GET /api/ops/metrics (24 h)', Math.min(CONCURRENCY, 4), SECONDS, () => call(ops, 'GET', '/ops/metrics')),
      await load('POST /api/auth/login (argon2id)', Math.min(CONCURRENCY, 4), SECONDS, () => login('bench-1@clientflow.test')),
    ];
    // Drop the autosave draft so the pipeline can create a fresh application for bench-0.
    await sql`delete from applications where id = ${draft.id}`;

    const pipe = await pipeline();
    const env = {
      date: new Date().toISOString(),
      cpu: os.cpus()[0]?.model ?? 'unknown',
      cores: os.cpus().length,
      memoryGb: Math.round(os.totalmem() / 1024 ** 3),
      os: `${os.type()} ${os.release()} (${os.arch()})`,
      node: process.version,
      docker: (() => { try { return execSync('docker --version').toString().trim(); } catch { return 'unknown'; } })(),
      extractor: process.env.WORKER_EXTRACTOR ?? 'auto',
      settings: { backgroundApps: BG_APPS, seconds: SECONDS, concurrency: CONCURRENCY, pipeline: PIPELINE },
    };
    writeFileSync(new URL('../docs/perf-results.json', import.meta.url), JSON.stringify({ env, api, pipeline: pipe }, null, 2) + '\n');
    console.log('\nWrote docs/perf-results.json');
  } finally {
    await cleanup();
    await sql.end();
  }
}

await main();
