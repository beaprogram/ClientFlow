import { and, eq, gte, sql } from '@clientflow/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { applications, crmDeliveries, events, processingJobs, recordEvent } from '@clientflow/db';
import type { OpsMetricsDTO } from '@clientflow/shared';
import { loadAccessibleApplication, requireOps } from '../auth/guards.js';
import { buildApplicationDetailDTO } from '../dto.js';
import { conflict, notFound } from '../errors.js';
import type { Deps } from '../server.js';

export const crmRoutes =
  ({ db }: Deps): FastifyPluginAsync =>
  async (app) => {
    /** Ops: send a delivery that needs attention again (e.g. after the CRM outage is over). */
    app.post<{ Params: { id: string } }>('/applications/:id/crm-delivery/retry', async (req) => {
      const user = requireOps(req);
      const application = await loadAccessibleApplication(db, user, req.params.id);
      await db.transaction(async (tx) => {
        const [d] = await tx
          .update(crmDeliveries)
          .set({ status: 'pending', cycleAttempts: 0, nextAttemptAt: sql`now()`, lockedUntil: null, updatedAt: new Date() })
          .where(and(eq(crmDeliveries.applicationId, application.id), eq(crmDeliveries.status, 'needs_attention')))
          .returning({ id: crmDeliveries.id, attempts: crmDeliveries.attempts });
        if (!d) {
          const [exists] = await tx.select({ s: crmDeliveries.status }).from(crmDeliveries).where(eq(crmDeliveries.applicationId, application.id));
          if (!exists) throw notFound('CRM delivery');
          throw conflict('Only deliveries that need attention can be retried.');
        }
        await recordEvent(tx, { applicationId: application.id, actorUserId: user.id, type: 'crm_delivery_retry_requested', payload: { deliveryId: d.id, attemptsSoFar: d.attempts } });
      });
      return buildApplicationDetailDTO(db, application);
    });

    /** Ops: processing and delivery health over a recent window. */
    app.get<{ Querystring: { hours?: string } }>('/ops/metrics', async (req): Promise<OpsMetricsDTO> => {
      requireOps(req);
      const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 30);
      const since = new Date(Date.now() - hours * 3600_000);
      const pct = async (type: string, extra = sql`true`) => {
        const [r] = await db
          .select({
            n: sql<number>`count(*)::int`,
            p50: sql<number | null>`percentile_cont(0.5) within group (order by (${events.payload}->>'durationMs')::numeric)`,
            p95: sql<number | null>`percentile_cont(0.95) within group (order by (${events.payload}->>'durationMs')::numeric)`,
          })
          .from(events)
          .where(and(eq(events.type, type), gte(events.createdAt, since), extra));
        return { n: r?.n ?? 0, p50: r?.p50 == null ? null : Math.round(Number(r.p50)), p95: r?.p95 == null ? null : Math.round(Number(r.p95)) };
      };
      const countEvents = async (type: string, extra = sql`true`) => {
        const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(events).where(and(eq(events.type, type), gte(events.createdAt, since), extra));
        return r?.n ?? 0;
      };

      const [appRows, crmRows, [queued], processing, attempts, [delivered]] = await Promise.all([
        db.select({ status: applications.status, n: sql<number>`count(*)::int` }).from(applications).groupBy(applications.status),
        db.select({ status: crmDeliveries.status, n: sql<number>`count(*)::int` }).from(crmDeliveries).groupBy(crmDeliveries.status),
        db.select({ n: sql<number>`count(*)::int` }).from(processingJobs).where(eq(processingJobs.status, 'queued')),
        pct('processing_completed'),
        pct('crm_delivery_attempt'),
        db
          .select({ mean: sql<number | null>`avg((${events.payload}->>'attempts')::numeric)` })
          .from(events)
          .where(and(eq(events.type, 'crm_delivered'), gte(events.createdAt, since))),
      ]);

      return {
        windowHours: hours,
        applications: Object.fromEntries(appRows.map((r) => [r.status, r.n])),
        processing: {
          completed: processing.n,
          failedAttempts: await countEvents('processing_failed'),
          p50Ms: processing.p50,
          p95Ms: processing.p95,
          queuedJobs: queued?.n ?? 0,
        },
        crm: {
          byStatus: Object.fromEntries(crmRows.map((r) => [r.status, r.n])),
          attempts: attempts.n,
          successfulAttempts: await countEvents('crm_delivery_attempt', sql`${events.payload}->>'outcome' = 'delivered'`),
          replayedResponses: await countEvents('crm_delivery_attempt', sql`${events.payload}->>'replayed' = 'true'`),
          p50Ms: attempts.p50,
          p95Ms: attempts.p95,
          meanAttemptsToDeliver: delivered?.mean == null ? null : Math.round(Number(delivered.mean) * 100) / 100,
        },
      };
    });
  };
