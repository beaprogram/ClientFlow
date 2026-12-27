import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyServerOptions } from 'fastify';
import type { Sql } from 'postgres';
import { z } from 'zod';

/**
 * A stand-in for an external CRM. It lives in its own `mock_crm` schema and is
 * only reachable over HTTP, like a real third-party API.
 *
 * - POST /v1/clients creates a client. An `Idempotency-Key` header makes retries
 *   safe: the same key replays the original response instead of creating a duplicate;
 *   reusing a key with a different body is a 409.
 * - Faults can be injected per request (POST /__admin/faults) or at random (rates),
 *   including "timeout_after_commit": the record is created but the response is
 *   delayed past the caller's timeout — exactly the case idempotency keys exist for.
 */

export type Fault = 'error_503' | 'error_500' | 'rate_limit' | 'timeout' | 'timeout_after_commit' | 'reject_422';

export interface MockCrmOptions {
  sql: Sql;
  apiKey: string;
  /** How long a "timeout" fault stalls before responding. Should exceed the caller's timeout. */
  stallMs?: number;
  failureRate?: number; // random 503s
  timeoutRate?: number; // random stalls (after commit)
  latencyMs?: number;
  random?: () => number;
  /** When set, /__admin routes require the header `x-admin-token`. Set it on any public deployment. */
  adminToken?: string;
}

export async function ensureSchema(sql: Sql) {
  await sql`create schema if not exists mock_crm`;
  await sql`
    create table if not exists mock_crm.clients (
      id text primary key,
      external_ref text not null,
      payload jsonb not null,
      created_at timestamptz not null default now()
    )`;
  await sql`
    create table if not exists mock_crm.idempotency_keys (
      key text primary key,
      request_hash text not null,
      client_id text not null references mock_crm.clients(id),
      created_at timestamptz not null default now()
    )`;
}

const clientSchema = z.object({
  externalRef: z.string().min(1),
  fullName: z.string().min(1),
  email: z.string().email(),
  phone: z.string().min(1),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  address: z.object({
    line1: z.string().min(1),
    line2: z.string().optional().nullable(),
    city: z.string().min(1),
    region: z.string().min(1),
    postalCode: z.string().min(1),
    country: z.string().min(1),
  }),
  onboarding: z.record(z.string(), z.unknown()).optional(),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hashBody = (b: unknown) => createHash('sha256').update(JSON.stringify(b)).digest('hex');

export async function buildMockCrm(opts: MockCrmOptions, fastifyOpts: FastifyServerOptions = {}) {
  const { sql } = opts;
  const random = opts.random ?? Math.random;
  const stallMs = opts.stallMs ?? 15_000;
  const faults: Fault[] = [];
  const stats = { requests: 0, created: 0, replayed: 0, faults: 0 };

  await ensureSchema(sql);
  const app = Fastify(fastifyOpts);

  const authorized = (header: string | undefined) => {
    const given = Buffer.from(header?.replace(/^Bearer /, '') ?? '');
    const expected = Buffer.from(opts.apiKey);
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  // ---- Admin (test/demo control) ---------------------------------------------
  app.addHook('onRequest', async (req, reply) => {
    if (opts.adminToken && req.url.startsWith('/__admin') && req.headers['x-admin-token'] !== opts.adminToken) {
      return reply.status(401).send({ error: 'unauthorized' });
    }
  });
  app.post<{ Body: { faults?: Fault[]; clear?: boolean } }>('/__admin/faults', async (req) => {
    if (req.body?.clear) {
      faults.length = 0;
      Object.assign(stats, { requests: 0, created: 0, replayed: 0, faults: 0 });
    }
    faults.push(...(req.body?.faults ?? []));
    return { queued: [...faults] };
  });
  app.get('/__admin/stats', async () => ({ ...stats, queuedFaults: [...faults] }));
  app.get('/health', async () => ({ ok: true }));

  // ---- Public API ------------------------------------------------------------
  app.get('/v1/clients', async (req, reply) => {
    if (!authorized(req.headers.authorization)) return reply.status(401).send({ error: 'unauthorized' });
    const { externalRef } = req.query as { externalRef?: string };
    const rows = externalRef
      ? await sql`select * from mock_crm.clients where external_ref = ${externalRef} order by created_at`
      : await sql`select * from mock_crm.clients order by created_at`;
    return { data: rows.map((r) => ({ id: r.id, externalRef: r.external_ref, ...r.payload, createdAt: r.created_at })) };
  });

  app.post('/v1/clients', async (req, reply) => {
    stats.requests++;
    if (!authorized(req.headers.authorization)) return reply.status(401).send({ error: 'unauthorized', message: 'Invalid API key' });
    if (opts.latencyMs) await sleep(opts.latencyMs);

    let fault = faults.shift();
    if (!fault && opts.failureRate && random() < opts.failureRate) fault = 'error_503';
    if (!fault && opts.timeoutRate && random() < opts.timeoutRate) fault = 'timeout_after_commit';
    if (fault) stats.faults++;

    if (fault === 'error_503') return reply.status(503).send({ error: 'unavailable', message: 'CRM is temporarily unavailable' });
    if (fault === 'error_500') return reply.status(500).send({ error: 'internal', message: 'Unexpected CRM error' });
    if (fault === 'rate_limit') return reply.status(429).header('retry-after', '1').send({ error: 'rate_limited' });
    if (fault === 'timeout') {
      await sleep(stallMs);
      return reply.status(504).send({ error: 'gateway_timeout' });
    }
    if (fault === 'reject_422') return reply.status(422).send({ error: 'validation', message: 'Simulated validation failure' });

    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8) {
      return reply.status(400).send({ error: 'idempotency_key_required', message: 'Send an Idempotency-Key header' });
    }
    const parsed = clientSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(422).send({ error: 'validation', issues: parsed.error.issues });
    const requestHash = hashBody(parsed.data);

    // One transaction per key, serialized by an advisory lock: concurrent retries wait, then replay.
    const outcome = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${key}))`;
      const [existing] = await tx`select k.request_hash, c.* from mock_crm.idempotency_keys k join mock_crm.clients c on c.id = k.client_id where k.key = ${key}`;
      if (existing) {
        if (existing.request_hash !== requestHash) return { conflict: true as const };
        return { replay: true as const, row: existing };
      }
      const id = `crm_${randomBytes(8).toString('hex')}`;
      const [row] = await tx`insert into mock_crm.clients (id, external_ref, payload) values (${id}, ${parsed.data.externalRef}, ${tx.json(parsed.data as never)}) returning *`;
      await tx`insert into mock_crm.idempotency_keys (key, request_hash, client_id) values (${key}, ${requestHash}, ${id})`;
      return { replay: false as const, row: row! };
    });

    if ('conflict' in outcome) {
      return reply.status(409).send({ error: 'idempotency_conflict', message: 'Idempotency-Key reused with a different request body' });
    }
    const body = { id: outcome.row.id as string, externalRef: outcome.row.external_ref as string, createdAt: outcome.row.created_at };
    if (outcome.replay) stats.replayed++;
    else stats.created++;

    // The record is committed; now pretend the network ate the response.
    if (fault === 'timeout_after_commit') await sleep(stallMs);

    return reply
      .status(outcome.replay ? 200 : 201)
      .header('idempotent-replayed', String(outcome.replay))
      .send(body);
  });

  return app;
}
