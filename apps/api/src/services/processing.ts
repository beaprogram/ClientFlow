import { and, eq, isNull, lt, sql } from '@clientflow/db/orm';
import { documents, processingJobs, recordEvent, type DB } from '@clientflow/db';
import type { Queue } from './queue.js';

/**
 * Creates a new processing job for a document and sends it to the queue.
 * The job row is committed before the send; if the send fails, the job stays
 * `queued` with no `enqueued_at` and the sweeper re-sends it.
 */
export async function enqueueDocument(
  db: DB,
  queue: Queue,
  opts: { documentId: string; applicationId: string; actorUserId: string | null; reason: 'submitted' | 'retry' },
  log?: { warn: (o: object, msg: string) => void },
): Promise<string> {
  const job = await db.transaction(async (tx) => {
    const [{ next } = { next: 1 }] = await tx
      .select({ next: sql<number>`coalesce(max(${processingJobs.attempt}), 0) + 1` })
      .from(processingJobs)
      .where(eq(processingJobs.documentId, opts.documentId));
    const [job] = await tx
      .insert(processingJobs)
      .values({ documentId: opts.documentId, attempt: Number(next) })
      .returning();
    await tx
      .update(documents)
      .set({ processingStatus: 'pending', processingError: null, updatedAt: new Date() })
      .where(eq(documents.id, opts.documentId));
    await recordEvent(tx, {
      applicationId: opts.applicationId,
      actorUserId: opts.actorUserId,
      type: opts.reason === 'retry' ? 'processing_retry_requested' : 'processing_queued',
      payload: { documentId: opts.documentId, jobId: job!.id, attempt: job!.attempt },
    });
    return job!;
  });

  await sendJob(db, queue, job.id, opts.documentId, log);
  return job.id;
}

async function sendJob(
  db: DB,
  queue: Queue,
  jobId: string,
  documentId: string,
  log?: { warn: (o: object, msg: string) => void },
): Promise<boolean> {
  try {
    await queue.send({ jobId, documentId });
    await db.update(processingJobs).set({ enqueuedAt: new Date() }).where(eq(processingJobs.id, jobId));
    return true;
  } catch (err) {
    log?.warn({ err, jobId }, 'Failed to enqueue processing job; sweeper will retry');
    return false;
  }
}

/** Re-sends jobs whose initial send failed. Safe to run repeatedly. */
export async function sweepUnsentJobs(db: DB, queue: Queue, olderThanMs = 60_000): Promise<number> {
  const stuck = await db
    .select({ id: processingJobs.id, documentId: processingJobs.documentId })
    .from(processingJobs)
    .where(and(
        eq(processingJobs.status, 'queued'),
        isNull(processingJobs.enqueuedAt),
        // created_at is written with the DB clock, so compare on the DB clock too.
        lt(processingJobs.createdAt, sql`now() - make_interval(secs => ${olderThanMs / 1000})`),
      ))
    .limit(100);
  let sent = 0;
  for (const j of stuck) if (await sendJob(db, queue, j.id, j.documentId)) sent++;
  return sent;
}
