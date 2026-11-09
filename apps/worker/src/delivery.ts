import { and, eq, inArray, lt, lte, or, sql } from '@clientflow/db/orm';
import { crmDeliveries, recordEvent, type DB } from '@clientflow/db';

export interface DeliveryDeps {
  db: DB;
  crm: { baseUrl: string; apiKey: string; timeoutMs: number };
  /** Automatic attempts per cycle before the delivery needs a person. */
  maxAttempts: number;
  /** First retry delay; doubles each attempt (with jitter), capped at 5 minutes. */
  retryBaseMs: number;
  /** How long a claimed delivery is reserved; must exceed the request timeout. */
  leaseMs: number;
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
  fetch?: typeof fetch;
  random?: () => number;
}

type Delivery = typeof crmDeliveries.$inferSelect;

type AttemptResult =
  | { kind: 'delivered'; status: number; crmClientId: string; replayed: boolean }
  | { kind: 'retryable'; status: number | null; error: string; retryAfterMs?: number }
  | { kind: 'permanent'; status: number; error: string };

/**
 * Claims due deliveries with FOR UPDATE SKIP LOCKED, so several workers can run
 * this concurrently without attempting the same delivery twice. Expired leases
 * (a worker died mid-attempt) are reclaimed.
 */
export async function claimDueDeliveries(db: DB, limit: number, leaseMs: number): Promise<Delivery[]> {
  // All time comparisons use the database clock: due times are written with the DB's now(),
  // and app servers' clocks can drift from it.
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: crmDeliveries.id })
      .from(crmDeliveries)
      .where(
        or(
          and(inArray(crmDeliveries.status, ['pending', 'retrying']), lte(crmDeliveries.nextAttemptAt, sql`now()`)),
          and(eq(crmDeliveries.status, 'in_progress'), lt(crmDeliveries.lockedUntil, sql`now()`)),
        ),
      )
      .orderBy(crmDeliveries.nextAttemptAt)
      .limit(limit)
      .for('update', { skipLocked: true });
    if (!due.length) return [];
    return tx
      .update(crmDeliveries)
      .set({ status: 'in_progress', // Millisecond precision so the lease round-trips exactly through a JS Date (used as the lease token).
        lockedUntil: sql`date_trunc('milliseconds', now() + make_interval(secs => ${leaseMs / 1000}))`, updatedAt: sql`now()` })
      .where(inArray(crmDeliveries.id, due.map((d) => d.id)))
      .returning();
  });
}

async function send(deps: DeliveryDeps, d: Delivery): Promise<AttemptResult> {
  const doFetch = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${deps.crm.baseUrl}/v1/clients`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${deps.crm.apiKey}`,
        'Idempotency-Key': d.idempotencyKey,
      },
      body: JSON.stringify(d.payload),
      signal: AbortSignal.timeout(deps.crm.timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    // Unknown outcome: the CRM may have created the record. Retrying with the same key is safe.
    return { kind: 'retryable', status: null, error: timedOut ? `Timed out after ${deps.crm.timeoutMs} ms` : `Network error: ${(err as Error).message}` };
  }

  const text = await res.text().catch(() => '');
  let body: Record<string, unknown> = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  const message = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : text.slice(0, 200);

  if (res.ok && typeof body.id === 'string') {
    return { kind: 'delivered', status: res.status, crmClientId: body.id, replayed: res.headers.get('idempotent-replayed') === 'true' };
  }
  if (res.ok) return { kind: 'retryable', status: res.status, error: 'CRM response had no client id' };
  if (res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500) {
    const retryAfter = Number(res.headers.get('retry-after'));
    return { kind: 'retryable', status: res.status, error: `HTTP ${res.status}: ${message}`, retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined };
  }
  // 400/401/403/404/409/422: retrying the same request won't help; a person needs to look.
  return { kind: 'permanent', status: res.status, error: `HTTP ${res.status}: ${message}` };
}

export function backoffMs(deps: Pick<DeliveryDeps, 'retryBaseMs' | 'random'>, cycleAttempt: number): number {
  const base = Math.min(deps.retryBaseMs * 2 ** (cycleAttempt - 1), 5 * 60_000);
  const jitter = 0.8 + 0.4 * (deps.random ?? Math.random)();
  return Math.round(base * jitter);
}

/** Makes one attempt for a claimed delivery and records the outcome. */
export async function attemptDelivery(deps: DeliveryDeps, d: Delivery): Promise<AttemptResult['kind']> {
  const attempt = d.attempts + 1;
  const cycleAttempt = d.cycleAttempts + 1;
  const started = Date.now();
  const result = await send(deps, d);
  const durationMs = Date.now() - started;
  const now = new Date();
  // Retry times are relative to the database clock, which the claim query compares against.
  const [{ dbNow } = { dbNow: now }] = await deps.db.execute<{ dbNow: Date }>(sql`select now() as "dbNow"`).then((r) => r as unknown as { dbNow: Date }[]);

  const outcome =
    result.kind === 'retryable' && cycleAttempt >= deps.maxAttempts ? ({ ...result, kind: 'exhausted' } as const) : result;

  await deps.db.transaction(async (tx) => {
    const base = { attempts: attempt, cycleAttempts: cycleAttempt, lockedUntil: null, updatedAt: now };
    let set: Partial<typeof crmDeliveries.$inferInsert>;
    if (outcome.kind === 'delivered') {
      set = { ...base, status: 'delivered', crmClientId: outcome.crmClientId, deliveredAt: now, lastStatusCode: outcome.status, lastError: null };
    } else if (outcome.kind === 'retryable') {
      const delay = Math.max(backoffMs(deps, cycleAttempt), outcome.retryAfterMs ?? 0);
      set = { ...base, status: 'retrying', nextAttemptAt: new Date(new Date(dbNow).getTime() + delay), lastStatusCode: outcome.status, lastError: outcome.error };
    } else {
      set = { ...base, status: 'needs_attention', lastStatusCode: outcome.status, lastError: outcome.error };
    }

    // Only the holder of the current lease may record a result.
    const updated = await tx
      .update(crmDeliveries)
      .set(set)
      .where(and(eq(crmDeliveries.id, d.id), eq(crmDeliveries.status, 'in_progress'), eq(crmDeliveries.lockedUntil, d.lockedUntil!)))
      .returning({ id: crmDeliveries.id });
    if (!updated.length) {
      deps.log.warn({ deliveryId: d.id }, 'Lost the delivery lease before recording the result; another worker owns it');
      return;
    }

    await recordEvent(tx, {
      applicationId: d.applicationId,
      type: 'crm_delivery_attempt',
      payload: {
        deliveryId: d.id,
        attempt,
        outcome: outcome.kind,
        statusCode: outcome.status,
        durationMs,
        ...(outcome.kind === 'delivered' ? { replayed: outcome.replayed, crmClientId: outcome.crmClientId } : { error: outcome.error }),
        ...(outcome.kind === 'retryable' ? { nextAttemptAt: set.nextAttemptAt!.toISOString() } : {}),
      },
    });
    if (outcome.kind === 'delivered') {
      await recordEvent(tx, { applicationId: d.applicationId, type: 'crm_delivered', payload: { deliveryId: d.id, crmClientId: outcome.crmClientId, attempts: attempt } });
    } else if (outcome.kind === 'permanent' || outcome.kind === 'exhausted') {
      await recordEvent(tx, {
        applicationId: d.applicationId,
        type: 'crm_delivery_failed',
        payload: { deliveryId: d.id, attempts: attempt, reason: outcome.kind === 'exhausted' ? 'retries_exhausted' : 'rejected', error: outcome.error },
      });
    }
  });

  const level = outcome.kind === 'delivered' ? 'info' : 'warn';
  deps.log[level](
    { deliveryId: d.id, applicationId: d.applicationId, attempt, outcome: outcome.kind, statusCode: outcome.status, durationMs },
    `CRM delivery attempt: ${outcome.kind}`,
  );
  return outcome.kind === 'exhausted' ? 'permanent' : outcome.kind;
}

/** Claims and attempts due deliveries. Returns how many were attempted. */
export async function deliverDue(deps: DeliveryDeps, limit = 5): Promise<number> {
  const claimed = await claimDueDeliveries(deps.db, limit, deps.leaseMs);
  await Promise.all(claimed.map((d) => attemptDelivery(deps, d)));
  return claimed.length;
}

