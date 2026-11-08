import postgres from 'postgres';
import { eq } from '@clientflow/db/orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildMockCrm, type Fault } from '../../mock-crm/src/server.js';
import { attemptDelivery, backoffMs, claimDueDeliveries, deliverDue, type DeliveryDeps } from '../../worker/src/delivery.js';
import { api, login, runWorker, schema, submitApplication, useTestContext } from './helpers.js';

const ctx = useTestContext();
const crmSql = postgres(process.env.TEST_DATABASE_URL!, { max: 5, onnotice: () => {} });
let crm: Awaited<ReturnType<typeof buildMockCrm>>;
let baseUrl = '';

beforeAll(async () => {
  crm = await buildMockCrm({ sql: crmSql, apiKey: 'test-crm-key', stallMs: 1500 });
  baseUrl = await crm.listen({ port: 0, host: '127.0.0.1' });
});
beforeEach(async () => {
  await crmSql`truncate mock_crm.idempotency_keys, mock_crm.clients`;
  await crm.inject({ method: 'POST', url: '/__admin/faults', payload: { clear: true } });
});
afterAll(async () => {
  await crm.close();
  await crmSql.end();
});

const silent = { info: () => {}, warn: () => {} };
const deps = (over: Partial<DeliveryDeps> = {}): DeliveryDeps => ({
  db: ctx.db,
  crm: { baseUrl, apiKey: 'test-crm-key', timeoutMs: 500 },
  maxAttempts: 4,
  retryBaseMs: 1000,
  leaseMs: 5000,
  log: silent,
  random: () => 0.5,
  ...over,
});
const injectFaults = (faults: Fault[]) => crm.inject({ method: 'POST', url: '/__admin/faults', payload: { faults } });
const crmClients = async () => (await crmSql`select * from mock_crm.clients`) as unknown as { id: string; external_ref: string }[];

/** Runs delivery rounds, fast-forwarding backoff between rounds, until nothing is due. */
async function drain(d = deps(), rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    const n = await deliverDue(d);
    await ctx.db.update(schema.crmDeliveries).set({ nextAttemptAt: new Date(0) }).where(eq(schema.crmDeliveries.status, 'retrying'));
    if (n === 0) return;
  }
}

async function approved(): Promise<{ applicationId: string; ops: ReturnType<typeof api> }> {
  const { applicationId } = await submitApplication(ctx);
  await runWorker(ctx);
  const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
  const res = await ops('POST', `/api/applications/${applicationId}/approve`);
  if (res.statusCode !== 200) throw new Error(res.body);
  return { applicationId, ops };
}

const delivery = async (applicationId: string) =>
  (await ctx.db.select().from(schema.crmDeliveries).where(eq(schema.crmDeliveries.applicationId, applicationId)))[0]!;
const attemptEvents = async (applicationId: string) =>
  (await ctx.db.select().from(schema.events).where(eq(schema.events.applicationId, applicationId)).orderBy(schema.events.seq))
    .filter((e) => e.type === 'crm_delivery_attempt')
    .map((e) => e.payload as { outcome: string; replayed?: boolean; statusCode: number | null });

describe('CRM delivery', () => {
  it('approval records a delivery in the same transaction, with a snapshot and idempotency key', async () => {
    const { applicationId, ops } = await approved();
    const d = await delivery(applicationId);
    expect(d).toMatchObject({ status: 'pending', attempts: 0, idempotencyKey: `clientflow-application-${applicationId}` });
    expect(d.payload).toMatchObject({
      externalRef: applicationId,
      fullName: 'Maya Chen',
      address: { line1: '742 Evergreen Terrace', postalCode: '97403' },
      onboarding: { approvedBy: 'Olivia Ortiz' },
    });
    const detail = (await ops('GET', `/api/ops/applications/${applicationId}`)).json();
    expect(detail.status).toBe('approved'); // approval stands even before delivery
    expect(detail.crmDelivery.status).toBe('pending');
  });

  it('delivers an approved application', async () => {
    const { applicationId, ops } = await approved();
    await drain();
    const d = await delivery(applicationId);
    expect(d.status).toBe('delivered');
    const clients = await crmClients();
    expect(clients).toHaveLength(1);
    expect(clients[0]).toMatchObject({ id: d.crmClientId, external_ref: applicationId });
    expect((await ops('GET', `/api/ops/applications/${applicationId}`)).json().crmDelivery).toMatchObject({ status: 'delivered', attempts: 1 });
  });

  it('recovers from temporary failures without duplicates', async () => {
    const { applicationId } = await approved();
    await injectFaults(['error_503', 'rate_limit', 'error_500']);
    await drain();
    expect((await delivery(applicationId)).status).toBe('delivered');
    expect((await attemptEvents(applicationId)).map((e) => [e.outcome, e.statusCode])).toEqual([
      ['retryable', 503],
      ['retryable', 429],
      ['retryable', 500],
      ['delivered', 201],
    ]);
    expect(await crmClients()).toHaveLength(1);
  });

  it('a timeout after the CRM committed is retried safely: the retry replays, no duplicate', async () => {
    const { applicationId } = await approved();
    await injectFaults(['timeout_after_commit']);
    await drain();
    const events = await attemptEvents(applicationId);
    expect(events.map((e) => e.outcome)).toEqual(['retryable', 'delivered']);
    expect(events[1]).toMatchObject({ replayed: true, statusCode: 200 });
    expect(await crmClients()).toHaveLength(1);
  });

  it('a rejected request needs attention immediately; ops can retry it', async () => {
    const { applicationId, ops } = await approved();
    await injectFaults(['reject_422']);
    await drain();
    let d = await delivery(applicationId);
    expect(d).toMatchObject({ status: 'needs_attention', attempts: 1, lastStatusCode: 422 });

    const list = (await ops('GET', '/api/ops/applications?crm=needs_attention')).json();
    expect(list.items.map((i: { id: string; crmStatus: string }) => [i.id, i.crmStatus])).toEqual([[applicationId, 'needs_attention']]);

    expect((await ops('POST', `/api/applications/${applicationId}/crm-delivery/retry`)).statusCode).toBe(200);
    await drain();
    d = await delivery(applicationId);
    expect(d).toMatchObject({ status: 'delivered', attempts: 2 });
    expect((await ops('POST', `/api/applications/${applicationId}/crm-delivery/retry`)).statusCode).toBe(409);
  });

  it('stops after the retry limit and asks for attention', async () => {
    const { applicationId } = await approved();
    await injectFaults(['error_503', 'error_503', 'error_503', 'error_503', 'error_503']);
    await drain();
    const d = await delivery(applicationId);
    expect(d).toMatchObject({ status: 'needs_attention', attempts: 4, lastStatusCode: 503 });
    const failed = await ctx.db.select().from(schema.events).where(eq(schema.events.type, 'crm_delivery_failed'));
    expect(failed[0]!.payload).toMatchObject({ reason: 'retries_exhausted', attempts: 4 });
  });

  it('concurrent workers never attempt the same delivery twice', async () => {
    const { applicationId } = await approved();
    const counts = await Promise.all([deliverDue(deps()), deliverDue(deps()), deliverDue(deps())]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect((await crm.inject({ method: 'GET', url: '/__admin/stats' })).json().requests).toBe(1);
    expect((await delivery(applicationId)).status).toBe('delivered');
  });

  it("reclaims a delivery whose worker died mid-attempt (expired lease)", async () => {
    const { applicationId } = await approved();
    const [claimed] = await claimDueDeliveries(ctx.db, 1, 5000);
    expect(claimed!.applicationId).toBe(applicationId);
    expect(await claimDueDeliveries(ctx.db, 1, 5000)).toEqual([]); // leased
    await ctx.db.update(schema.crmDeliveries).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(schema.crmDeliveries.id, claimed!.id));
    const [reclaimed] = await claimDueDeliveries(ctx.db, 1, 5000);
    expect(await attemptDelivery(deps(), reclaimed!)).toBe('delivered');
    // The original worker's late result is discarded: it no longer holds the lease.
    expect(await attemptDelivery(deps(), claimed!)).toBe('delivered');
    expect((await attemptEvents(applicationId))).toHaveLength(1);
    expect(await crmClients()).toHaveLength(1);
  });

  it('uses exponential backoff with jitter, capped at five minutes', () => {
    const d = { retryBaseMs: 2000, random: () => 0.5 };
    expect([1, 2, 3, 4].map((n) => backoffMs(d, n))).toEqual([2000, 4000, 8000, 16000]);
    expect(backoffMs(d, 20)).toBe(300_000);
    expect(backoffMs({ retryBaseMs: 2000, random: () => 0 }, 1)).toBe(1600);
  });

  it('reports processing and delivery metrics', async () => {
    const { ops } = await approved();
    await injectFaults(['error_503']);
    await drain();
    const m = (await ops('GET', '/api/ops/metrics')).json();
    expect(m.applications.approved).toBe(1);
    expect(m.processing.completed).toBe(2);
    expect(m.processing.p50Ms).not.toBeNull();
    expect(m.crm).toMatchObject({ byStatus: { delivered: 1 }, attempts: 2, successfulAttempts: 1, meanAttemptsToDeliver: 2 });
    expect((await api(ctx, await login(ctx, 'maya@clientflow.test'))('GET', '/api/ops/metrics')).statusCode).toBe(403);
  });
});

