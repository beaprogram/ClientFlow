import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { DB } from './client.js';
import { processingJobs } from './schema.js';

/**
 * A Postgres-backed stand-in for SQS, for hosting without AWS (QUEUE_DRIVER=postgres).
 * The processing_jobs row *is* the message, so there is nothing extra to send.
 * Semantics mirror SQS: each receive increments receive_count and hides the job
 * for a visibility timeout; the consumer either finishes it or defers it (backoff).
 * Claims use FOR UPDATE SKIP LOCKED so several pollers never receive the same job.
 */
export async function receiveJobs(
  db: DB,
  opts: { limit: number; visibilityMs: number; staleAfterMs: number },
): Promise<{ jobId: string; documentId: string; receiveCount: number }[]> {
  // Visibility is compared on the database clock (see deferJob), never the app server's.
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: processingJobs.id })
      .from(processingJobs)
      .where(
        or(
          and(
            inArray(processingJobs.status, ['queued', 'failed']),
            or(isNull(processingJobs.visibleAt), lte(processingJobs.visibleAt, sql`now()`)),
          ),
          // A consumer died mid-job: make it receivable again (processJob reclaims stale claims).
          and(eq(processingJobs.status, 'processing'), lt(processingJobs.startedAt, sql`now() - make_interval(secs => ${opts.staleAfterMs / 1000})`)),
        ),
      )
      .orderBy(asc(processingJobs.createdAt))
      .limit(opts.limit)
      .for('update', { skipLocked: true });
    if (!due.length) return [];
    const rows = await tx
      .update(processingJobs)
      .set({ receiveCount: sql`${processingJobs.receiveCount} + 1`, visibleAt: sql`now() + make_interval(secs => ${opts.visibilityMs / 1000})` })
      .where(inArray(processingJobs.id, due.map((d) => d.id)))
      .returning({ jobId: processingJobs.id, documentId: processingJobs.documentId, receiveCount: processingJobs.receiveCount });
    return rows;
  });
}

/** Hides a job until `delayMs` from now (retry backoff), like ChangeMessageVisibility. */
export async function deferJob(db: DB, jobId: string, delayMs: number) {
  await db
    .update(processingJobs)
    .set({ visibleAt: sql`now() + make_interval(secs => ${delayMs / 1000})` })
    .where(eq(processingJobs.id, jobId));
}
