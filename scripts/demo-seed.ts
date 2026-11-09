/**
 * Builds a demo dataset by driving the real running stack (API → S3 → SQS → worker → checks → CRM).
 * Every person and document is fictional.
 *
 *   npm run dev            # in another terminal (uses the stub extractor unless a key is set)
 *   npm run demo:seed -- --reset
 *
 * --reset empties the *development* database and the mock CRM first. It refuses to run
 * against a database whose name doesn't look like a dev database, unless --allow-remote-reset.
 *
 * Against a deployment (all-in-one server):
 *   DEMO_API_URL=https://<app>/api DEMO_CRM_URL=https://<app>/mock-crm DEMO_CRM_ADMIN_TOKEN=<token> \
 *   DATABASE_URL=<neon url> npm run demo:seed -- --reset --allow-remote-reset
 */
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { createDb, loadEnv } from '../packages/db/src/index.js';
import { DEMO_PASSWORD, seedUsers } from '../packages/db/src/seed.js';
import { DEMO_PEOPLE, type DemoPerson } from './demo-people.js';

loadEnv();
const API = process.env.DEMO_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4000}/api`;
const CRM = process.env.DEMO_CRM_URL ?? `http://127.0.0.1:${process.env.MOCK_CRM_PORT ?? 4500}`;
const crmAdminHeaders: Record<string, string> = {
  'content-type': 'application/json',
  ...(process.env.DEMO_CRM_ADMIN_TOKEN ? { 'x-admin-token': process.env.DEMO_CRM_ADMIN_TOKEN } : {}),
};
const SAMPLES = new URL('../samples/', import.meta.url);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

class Session {
  cookie = '';
  async call(method: string, path: string, body?: unknown): Promise<Json> {
    const res = await fetch(API + path, {
      method,
      headers: { cookie: this.cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const json = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  }
  static async login(email: string) {
    const s = new Session();
    await s.call('POST', '/auth/login', { email, password: DEMO_PASSWORD });
    return s;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(400);
  }
}

type Person = DemoPerson;
const people: Record<string, Person> = Object.fromEntries(DEMO_PEOPLE.filter((d) => d.key !== 'noah').map((d) => [d.key, d]));

async function upload(s: Session, appId: string, kind: string, filename: string) {
  const bytes = readFileSync(new URL(filename, SAMPLES));
  const p = await s.call('POST', `/applications/${appId}/documents`, { kind, filename, mime: 'application/pdf', size: bytes.length });
  const put = await fetch(p.uploadUrl, { method: 'PUT', headers: p.headers, body: bytes });
  if (!put.ok) throw new Error(`S3 upload failed: ${put.status}`);
  await s.call('POST', `/documents/${p.documentId}/complete`);
}

async function submit(p: Person): Promise<string> {
  const s = await Session.login(p.email);
  const app = await s.call('POST', '/applications');
  await s.call('PUT', `/applications/${app.id}`, p.form);
  await upload(s, app.id, 'id_document', p.id);
  await upload(s, app.id, 'proof_of_address', p.poa);
  await s.call('POST', `/applications/${app.id}/submit`);
  return app.id as string;
}

async function crmFaults(faults: string[]) {
  const res = await fetch(`${CRM}/__admin/faults`, { method: 'POST', headers: crmAdminHeaders, body: JSON.stringify({ faults }) });
  if (!res.ok) throw new Error(`Mock CRM admin rejected the request (${res.status}). Set DEMO_CRM_ADMIN_TOKEN.`);
}

async function reset() {
  const url = process.env.DATABASE_URL!;
  const dbName = new URL(url).pathname.slice(1);
  if (!/^clientflow(_dev)?$/.test(dbName) && !process.argv.includes('--allow-remote-reset')) {
    throw new Error(`Refusing to reset database "${dbName}". Pass --allow-remote-reset if this really is your demo deployment.`);
  }
  const { db, close } = createDb(url);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql`truncate table crm_deliveries, events, review_issues, extracted_fields, processing_jobs, documents, applications, sessions restart identity cascade`;
  await sql`truncate mock_crm.idempotency_keys, mock_crm.clients`.catch(() => {});
  await seedUsers(db);
  await sql.end();
  await close();
  await fetch(`${CRM}/__admin/faults`, { method: 'POST', headers: crmAdminHeaders, body: JSON.stringify({ clear: true }) });
  console.log('Reset development data.');
}

async function main() {
  await fetch(`${API}/health`).catch(() => {
    throw new Error(`API not reachable at ${API}. Start the stack with "npm run dev" first.`);
  });
  await fetch(`${CRM}/health`).catch(() => {
    throw new Error(`Mock CRM not reachable at ${CRM}.`);
  });
  if (process.argv.includes('--reset')) await reset();

  const ops = await Session.login('ops@clientflow.test');
  const detail = (id: string) => ops.call('GET', `/ops/applications/${id}`);
  const reviewable = (id: string) => until(`${id} to need review`, async () => ((await detail(id)).status === 'needs_review' ? true : undefined));
  const delivery = (id: string, status: string) =>
    until(`${id} CRM delivery to be ${status}`, async () => ((await detail(id)).crmDelivery?.status === status ? true : undefined), 90_000);

  console.log('Submitting applications…');
  const ids: Record<string, string> = {};
  for (const [key, person] of Object.entries(people)) ids[key] = await submit(person);
  await Promise.all(Object.values(ids).map(reviewable));

  console.log('Applying review decisions…');
  await ops.call('POST', `/applications/${ids.lucas}/notes`, { body: 'Low-confidence name on ID; asked for a clearer photo.' });
  await ops.call('POST', `/applications/${ids.lucas}/request-info`, {
    message: 'The photo of your ID is hard to read. Please upload a clearer, uncropped image of the front.',
    documentKinds: ['id_document'],
  });

  await ops.call('POST', `/applications/${ids.sam}/approve`);
  await delivery(ids.sam!, 'delivered');

  await crmFaults(['error_503', 'timeout_after_commit']); // temporary outage, then a lost response
  await ops.call('POST', `/applications/${ids.elena}/approve`);
  await delivery(ids.elena!, 'delivered');

  await crmFaults(['reject_422']); // permanent rejection
  await ops.call('POST', `/applications/${ids.tomas}/approve`);
  await delivery(ids.tomas!, 'needs_attention');

  // A draft that hasn't been submitted yet (not shown on the ops dashboard).
  const noah = await Session.login('noah@clientflow.test');
  const draft = await noah.call('POST', '/applications');
  await noah.call('PUT', `/applications/${draft.id}`, { legalName: 'Noah Kim', phone: '+1 415 555 0110', city: 'San Francisco' });

  console.log(`
Demo data ready (password for every account: ${DEMO_PASSWORD}):
  ops@clientflow.test     Operations reviewer
  priya@…  Needs review   clean, ready to approve
  maya@…   Needs review   address mismatch (blocking) → correct or request a new document
  jordan@… Needs review   ID extraction failed (blocking) → Retry processing / enter manually
  aisha@…  Needs review   proof of address too old (blocking)
  lucas@…  Awaiting client  clearer ID requested (log in as Lucas to see the request)
  sam@…    Approved       delivered to CRM on the first attempt
  elena@…  Approved       delivered after a 503 and a lost response (replayed, no duplicate)
  tomas@…  Approved       CRM rejected the record → Needs attention → Retry delivery
  noah@…   Draft          partially filled form (autosaved)`);
}

await main();
