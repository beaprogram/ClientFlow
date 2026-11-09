import { deferJob, receiveJobs } from '@clientflow/db';
import { eq } from '@clientflow/db/orm';
import { describe, expect, it } from 'vitest';
import { schema, submitApplication, useTestContext, workerDeps } from '../../api/test/helpers.js';
import { processJob } from '../src/process.js';

const ctx = useTestContext();
const opts = { limit: 5, visibilityMs: 60_000, staleAfterMs: 600_000 };

/** Drives the Postgres queue like the worker's pgLoop, fast-forwarding visibility between rounds. */
async function drain(rounds = 10) {
  const outcomes: string[] = [];
  for (let i = 0; i < rounds; i++) {
    await ctx.db.update(schema.processingJobs).set({ visibleAt: new Date(0) });
    const jobs = await receiveJobs(ctx.db, opts);
    if (!jobs.length) break;
    for (const j of jobs) {
      const outcome = await processJob(workerDeps(ctx), { jobId: j.jobId }, j.receiveCount);
      outcomes.push(outcome);
      if (outcome === 'retry') await deferJob(ctx.db, j.jobId, 5000);
    }
  }
  return outcomes;
}

describe('Postgres queue driver', () => {
  it('delivers each queued job once and hides it while in flight', async () => {
    await submitApplication(ctx);
    const first = await receiveJobs(ctx.db, opts);
    expect(first).toHaveLength(2);
    expect(first.every((j) => j.receiveCount === 1)).toBe(true);
    expect(await receiveJobs(ctx.db, opts)).toEqual([]); // invisible until processed or timed out
  });

  it('concurrent pollers never receive the same job', async () => {
    await submitApplication(ctx);
    const results = await Promise.all([receiveJobs(ctx.db, opts), receiveJobs(ctx.db, opts), receiveJobs(ctx.db, opts)]);
    const ids = results.flat().map((j) => j.jobId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('processes a full application to needs review', async () => {
    const { applicationId } = await submitApplication(ctx);
    expect(await drain()).toEqual(['ack', 'ack']);
    const [app] = await ctx.db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
    expect(app!.status).toBe('needs_review');
  });

  it('retries with increasing receive counts and gives up after three', async () => {
    const { documentIds } = await submitApplication(ctx, { idFilename: 'id_fail.pdf' });
    // The good document is acknowledged once; the failing one retries twice, then is acknowledged as dead.
    // (Both jobs share a creation time, so the order they're received in isn't fixed.)
    expect((await drain()).sort()).toEqual(['ack', 'ack', 'retry', 'retry']);
    const [job] = await ctx.db.select().from(schema.processingJobs).where(eq(schema.processingJobs.documentId, documentIds[0]!));
    expect(job).toMatchObject({ status: 'dead', receiveCount: 3 });
  });

  it('a deferred job is not received before its delay', async () => {
    await submitApplication(ctx);
    const [a, b] = await receiveJobs(ctx.db, opts);
    await ctx.db.update(schema.processingJobs).set({ visibleAt: new Date(0) }).where(eq(schema.processingJobs.id, b!.jobId));
    await deferJob(ctx.db, a!.jobId, 60_000);
    const again = await receiveJobs(ctx.db, opts);
    expect(again.map((j) => j.jobId)).toEqual([b!.jobId]);
    expect(again[0]!.receiveCount).toBe(2);
  });
});
