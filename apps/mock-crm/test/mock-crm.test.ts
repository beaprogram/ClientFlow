import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '@clientflow/db';
import { buildMockCrm } from '../src/server.js';

loadEnv();
const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 5, onnotice: () => {} });
let app: Awaited<ReturnType<typeof buildMockCrm>>;

const client = (over: Record<string, unknown> = {}) => ({
  externalRef: 'app-1',
  fullName: 'Maya Chen',
  email: 'maya.chen@example.com',
  phone: '+1 415 555 0134',
  dateOfBirth: '1990-04-12',
  address: { line1: '742 Evergreen Terrace', city: 'Springfield', region: 'OR', postalCode: '97403', country: 'United States' },
  ...over,
});
const post = (body: unknown, key: string | null = 'key-00000001', auth = 'Bearer secret') =>
  app.inject({ method: 'POST', url: '/v1/clients', payload: body as object, headers: { authorization: auth, ...(key ? { 'idempotency-key': key } : {}) } });

beforeAll(async () => {
  app = await buildMockCrm({ sql, apiKey: 'secret', stallMs: 50 });
});
beforeEach(async () => {
  await sql`truncate mock_crm.idempotency_keys, mock_crm.clients`;
  await app.inject({ method: 'POST', url: '/__admin/faults', payload: { clear: true } });
});
afterAll(async () => {
  await app.close();
  await sql.end();
});

describe('mock CRM', () => {
  it('requires an API key and an idempotency key', async () => {
    expect((await post(client(), 'key-00000001', 'Bearer nope')).statusCode).toBe(401);
    expect((await post(client(), null)).statusCode).toBe(400);
  });

  it('replays the original response for a repeated key instead of creating a duplicate', async () => {
    const first = await post(client());
    const second = await post(client());
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json().id).toBe(first.json().id);
    const [{ n }] = (await sql`select count(*)::int as n from mock_crm.clients`) as unknown as [{ n: number }];
    expect(n).toBe(1);
  });

  it('rejects a reused key with a different body', async () => {
    await post(client());
    expect((await post(client({ fullName: 'Someone Else' }))).statusCode).toBe(409);
  });

  it('creates exactly one record under concurrent requests with the same key', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => post(client())));
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
  });

  it('applies queued faults in order, then recovers', async () => {
    await app.inject({ method: 'POST', url: '/__admin/faults', payload: { faults: ['error_503', 'rate_limit', 'reject_422'] } });
    expect((await post(client())).statusCode).toBe(503);
    expect((await post(client())).statusCode).toBe(429);
    expect((await post(client())).statusCode).toBe(422);
    expect((await post(client())).statusCode).toBe(201);
  });

  it('timeout_after_commit stores the record even though the response is late', async () => {
    await app.inject({ method: 'POST', url: '/__admin/faults', payload: { faults: ['timeout_after_commit'] } });
    const r = await post(client());
    expect(r.statusCode).toBe(201); // inject waits; a real client would have timed out
    const [{ n }] = (await sql`select count(*)::int as n from mock_crm.clients`) as unknown as [{ n: number }];
    expect(n).toBe(1);
  });
});
