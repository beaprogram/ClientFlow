import { afterAll, beforeEach } from 'vitest';
import { createDb, loadEnv, schema, type DB } from '@clientflow/db';
import { sql } from '@clientflow/db/orm';
import { DEMO_PASSWORD, seedUsers } from '../../../packages/db/src/seed.js';
import { buildServer } from '../src/server.js';
import type { ProcessingMessage, Queue } from '../src/services/queue.js';
import type { ObjectInfo, Storage } from '../src/services/storage.js';

loadEnv();

/** In-memory S3 stand-in. `presignPut` returns a fake URL; tests "upload" with `put`. */
export class FakeStorage implements Storage {
  objects = new Map<string, ObjectInfo & { bytes: Uint8Array }>();
  async presignPut(key: string) {
    return `memory://put/${key}`;
  }
  async presignGet(key: string) {
    return `memory://get/${key}`;
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { size: o.size, contentType: o.contentType } : null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  put(key: string, bytes: Uint8Array, contentType: string) {
    this.objects.set(key, { bytes, size: bytes.byteLength, contentType });
  }
  async getObject(key: string) {
    const o = this.objects.get(key);
    if (!o) throw new Error(`NoSuchKey: ${key}`);
    return o.bytes;
  }
}

export class FakeQueue implements Queue {
  messages: ProcessingMessage[] = [];
  failNext = 0;
  async send(msg: ProcessingMessage) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('SQS unavailable');
    }
    this.messages.push(msg);
  }
  drain() {
    const m = this.messages;
    this.messages = [];
    return m;
  }
}

export interface TestContext {
  db: DB;
  storage: FakeStorage;
  queue: FakeQueue;
  app: Awaited<ReturnType<typeof buildServer>>;
}

/** Fresh database state and server for every test in the calling file. */
export function useTestContext(): TestContext {
  const { db, close } = createDb(process.env.TEST_DATABASE_URL!);
  const ctx = { db } as TestContext;

  beforeEach(async () => {
    await db.execute(
      sql`truncate table crm_deliveries, events, review_issues, extracted_fields, processing_jobs, documents, applications, sessions, users restart identity cascade`,
    );
    await seedUsers(db);
    ctx.storage = new FakeStorage();
    ctx.queue = new FakeQueue();
    await ctx.app?.close();
    ctx.app = await buildServer({ db, storage: ctx.storage, queue: ctx.queue, secureCookies: false });
  });

  afterAll(async () => {
    await ctx.app?.close();
    await close();
  });

  return ctx;
}

export const VALID_FORM = {
  legalName: 'Maya Chen',
  email: 'maya.chen@example.com',
  phone: '+1 415 555 0134',
  dateOfBirth: '1990-04-12',
  addressLine1: '742 Evergreen Terrace',
  addressLine2: '',
  city: 'Springfield',
  region: 'OR',
  postalCode: '97403',
  country: 'United States',
};

export async function login(ctx: TestContext, email: string): Promise<string> {
  const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: DEMO_PASSWORD } });
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.body}`);
  const c = res.cookies.find((c) => c.name === 'cf_session')!;
  return `cf_session=${c.value}`;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export function api(ctx: TestContext, cookie: string | null) {
  return (method: Method, url: string, payload?: unknown) =>
    ctx.app.inject({ method, url, payload: payload as object, headers: cookie ? { cookie } : {} });
}

/** Simulates the browser: presign → PUT to "S3" → confirm. Returns the document id. */
export async function uploadDocument(
  ctx: TestContext,
  cookie: string,
  applicationId: string,
  kind: 'id_document' | 'proof_of_address',
  filename = `${kind}.pdf`,
): Promise<string> {
  const call = api(ctx, cookie);
  const bytes = new TextEncoder().encode(`%PDF-1.4 fake ${kind}`);
  const res = await call('POST', `/api/applications/${applicationId}/documents`, {
    kind,
    filename,
    mime: 'application/pdf',
    size: bytes.byteLength,
  });
  if (res.statusCode !== 201) throw new Error(`presign failed: ${res.body}`);
  const { documentId, uploadUrl } = res.json();
  ctx.storage.put(uploadUrl.replace('memory://put/', ''), bytes, 'application/pdf');
  const done = await call('POST', `/api/documents/${documentId}/complete`);
  if (done.statusCode !== 200) throw new Error(`complete failed: ${done.body}`);
  return documentId;
}

/** Creates Maya's application with a valid form and both documents, and submits it. */
export async function submitApplication(
  ctx: TestContext,
  opts: { idFilename?: string; poaFilename?: string } = {},
): Promise<{ cookie: string; applicationId: string; documentIds: string[] }> {
  const cookie = await login(ctx, 'maya@clientflow.test');
  const call = api(ctx, cookie);
  const created = await call('POST', '/api/applications');
  const applicationId = created.json().id as string;
  await call('PUT', `/api/applications/${applicationId}`, VALID_FORM);
  const documentIds = [
    await uploadDocument(ctx, cookie, applicationId, 'id_document', opts.idFilename),
    await uploadDocument(ctx, cookie, applicationId, 'proof_of_address', opts.poaFilename),
  ];
  const sub = await call('POST', `/api/applications/${applicationId}/submit`);
  if (sub.statusCode !== 200) throw new Error(`submit failed: ${sub.body}`);
  return { cookie, applicationId, documentIds };
}

export { schema };

// ---- Worker simulation ------------------------------------------------------
import { createStubExtractor } from '../../worker/src/extractors/stub.js';
import type { Extractor } from '../../worker/src/extractors/types.js';
import { processJob, type ProcessDeps } from '../../worker/src/process.js';

const silent = { info: () => {}, warn: () => {} };

export function workerDeps(ctx: TestContext, extractor: Extractor = createStubExtractor({ slowMs: 0 })): ProcessDeps {
  return {
    db: ctx.db,
    getObject: (k) => ctx.storage.getObject(k),
    extractor,
    maxAttempts: 3,
    staleAfterMs: 90_000,
    log: silent,
  };
}

/**
 * Drains the fake queue like SQS + the worker would: each message is delivered
 * until acknowledged, with the receive count increasing on each redelivery.
 */
export async function runWorker(ctx: TestContext, extractor?: Extractor) {
  const deps = workerDeps(ctx, extractor);
  const outcomes: string[] = [];
  for (const msg of ctx.queue.drain()) {
    for (let receive = 1; receive <= deps.maxAttempts; receive++) {
      const outcome = await processJob(deps, msg, receive);
      outcomes.push(outcome);
      if (outcome === 'ack') break;
    }
  }
  return outcomes;
}
