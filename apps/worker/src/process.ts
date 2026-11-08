import { and, eq, inArray, isNull, lt, or, sql } from '@clientflow/db/orm';
import {
  applications,
  checkOptionsFromEnv,
  runChecks,
  type CheckOptions,
  documents,
  extractedFields,
  processingJobs,
  recordEvent,
  reviewIssues,
  type DB,
  type Tx,
} from '@clientflow/db';
import { DOCUMENT_KIND_LABELS } from '@clientflow/shared';
import { extractionResultSchema, type Extractor } from './extractors/types.js';

export interface ProcessDeps {
  db: DB;
  getObject: (key: string) => Promise<Uint8Array>;
  extractor: Extractor;
  /** After this many receives, a failing job is marked dead and the document failed. */
  maxAttempts: number;
  /** A job stuck in `processing` this long is assumed abandoned (worker crashed) and may be reclaimed. */
  staleAfterMs: number;
  /** Review check settings (proof-of-address recency, etc.). */
  checks?: CheckOptions;
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
}

export type Outcome = 'ack' | 'retry';

/**
 * Processes one queue message. Safe to call more than once for the same job:
 * the claim is an atomic conditional UPDATE, and extracted fields are upserted
 * on (document_id, field), so duplicates never create duplicate results.
 */
export async function processJob(
  deps: ProcessDeps,
  msg: { jobId: string },
  receiveCount: number,
): Promise<Outcome> {
  const { db, log } = deps;

  // 1. Claim.
  const staleCutoff = new Date(Date.now() - deps.staleAfterMs);
  const [job] = await db
    .update(processingJobs)
    .set({ status: 'processing', startedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(processingJobs.id, msg.jobId),
        or(
          inArray(processingJobs.status, ['queued', 'failed']),
          // Reclaim a job abandoned by a crashed worker.
          and(eq(processingJobs.status, 'processing'), lt(processingJobs.startedAt, staleCutoff)),
        ),
      ),
    )
    .returning();
  if (!job) {
    log.info({ jobId: msg.jobId }, 'Job already claimed or finished; dropping duplicate message');
    return 'ack';
  }

  const [doc] = await db.select().from(documents).where(eq(documents.id, job.documentId));
  if (!doc) {
    await finishJob(db, job.id, 'complete', 'Document no longer exists');
    return 'ack';
  }
  if (doc.supersededAt) {
    await finishJob(db, job.id, 'complete', 'Skipped: document was replaced');
    return 'ack';
  }
  const [application] = await db.select().from(applications).where(eq(applications.id, doc.applicationId));
  if (!application) return 'ack';

  await db.transaction(async (tx) => {
    await tx
      .update(documents)
      .set({ processingStatus: 'processing', updatedAt: new Date() })
      .where(eq(documents.id, doc.id));
    await recordEvent(tx, {
      applicationId: application.id,
      type: 'processing_started',
      payload: { documentId: doc.id, jobId: job.id, attempt: job.attempt, delivery: receiveCount },
    });
  });

  // 2. Extract. Nothing in this block touches the stored document.
  const started = Date.now();
  try {
    const bytes = await deps.getObject(doc.s3Key);
    const raw = await deps.extractor.extract({
      bytes,
      filename: doc.filename,
      mime: doc.mime,
      kind: doc.kind,
      attempt: receiveCount,
      hints: {
        legalName: application.legalName ?? undefined,
        addressLine1: application.addressLine1 ?? undefined,
        addressLine2: application.addressLine2 ?? undefined,
        city: application.city ?? undefined,
        region: application.region ?? undefined,
        postalCode: application.postalCode ?? undefined,
        country: application.country ?? undefined,
      },
    });
    const result = extractionResultSchema.parse(raw);

    // 3. Save results.
    await db.transaction(async (tx) => {
      await lockApplication(tx, application.id);
      for (const f of result.fields) {
        await tx
          .insert(extractedFields)
          .values({
            documentId: doc.id,
            field: f.field,
            extractedValue: f.value,
            sourcePage: f.sourcePage,
            sourceText: f.sourceText,
            confidence: f.confidence,
          })
          .onConflictDoUpdate({
            target: [extractedFields.documentId, extractedFields.field],
            // Reviewer corrections (reviewed_value) are kept.
            set: {
              extractedValue: f.value,
              sourcePage: f.sourcePage,
              sourceText: f.sourceText,
              confidence: f.confidence,
              updatedAt: new Date(),
            },
          });
      }
      await tx
        .update(processingJobs)
        .set({ status: 'complete', finishedAt: new Date(), error: null, updatedAt: new Date() })
        .where(eq(processingJobs.id, job.id));
      await tx
        .update(documents)
        .set({ processingStatus: 'complete', processingError: null, updatedAt: new Date() })
        .where(eq(documents.id, doc.id));
      await tx
        .update(reviewIssues)
        .set({ resolvedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(reviewIssues.documentId, doc.id),
            eq(reviewIssues.code, 'processing_failed'),
            isNull(reviewIssues.resolvedAt),
          ),
        );
      await recordEvent(tx, {
        applicationId: application.id,
        type: 'processing_completed',
        payload: {
          documentId: doc.id,
          jobId: job.id,
          extractor: deps.extractor.name,
          durationMs: Date.now() - started,
          fields: result.fields.map((f) => ({ field: f.field, value: f.value })),
        },
      });
      await advanceIfDone(tx, application.id, deps.checks ?? checkOptionsFromEnv());
    });
    log.info({ jobId: job.id, documentId: doc.id, durationMs: Date.now() - started }, 'Processing complete');
    return 'ack';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const permanent = (err as { permanent?: boolean }).permanent === true;
    const final = permanent || receiveCount >= deps.maxAttempts;
    log.warn({ jobId: job.id, documentId: doc.id, receiveCount, final, err: message }, 'Processing failed');

    await db.transaction(async (tx) => {
      await lockApplication(tx, application.id);
      await tx
        .update(processingJobs)
        .set({ status: final ? 'dead' : 'failed', error: message, finishedAt: final ? new Date() : null, updatedAt: new Date() })
        .where(eq(processingJobs.id, job.id));
      await tx
        .update(documents)
        .set({
          processingStatus: final ? 'failed' : 'processing',
          processingError: final ? message : null,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, doc.id));
      await recordEvent(tx, {
        applicationId: application.id,
        type: 'processing_failed',
        payload: { documentId: doc.id, jobId: job.id, delivery: receiveCount, final, permanent, error: message },
      });
      if (final) {
        const [open] = await tx
          .select({ id: reviewIssues.id })
          .from(reviewIssues)
          .where(and(eq(reviewIssues.documentId, doc.id), eq(reviewIssues.code, 'processing_failed'), isNull(reviewIssues.resolvedAt)));
        if (!open) {
          await tx.insert(reviewIssues).values({
            applicationId: application.id,
            documentId: doc.id,
            code: 'processing_failed',
            severity: 'blocking',
            message: `${DOCUMENT_KIND_LABELS[doc.kind]} could not be processed. Retry processing, enter the fields manually and resolve this issue, or request a new document.`,
          });
        }
        await advanceIfDone(tx, application.id, deps.checks ?? checkOptionsFromEnv());
      }
    });
    // Final failures are recorded and acknowledged; the document stays in S3 for a manual retry.
    return final ? 'ack' : 'retry';
  }
}

async function finishJob(db: DB, jobId: string, status: 'complete', note: string) {
  await db
    .update(processingJobs)
    .set({ status, error: note, finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(processingJobs.id, jobId));
}

/** Serializes "is everything done?" checks for one application across workers. */
async function lockApplication(tx: Tx, applicationId: string) {
  await tx.execute(sql`select id from ${applications} where ${applications.id} = ${applicationId} for update`);
}

/**
 * Once every current document has finished (or failed) processing, runs the
 * review checks and moves the application to needs_review.
 */
async function advanceIfDone(tx: Tx, applicationId: string, checks: CheckOptions) {
  const [app] = await tx.select({ status: applications.status }).from(applications).where(eq(applications.id, applicationId));
  if (!app || !['submitted', 'processing'].includes(app.status)) return;
  const unfinished = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.applicationId, applicationId),
        eq(documents.uploadStatus, 'uploaded'),
        isNull(documents.supersededAt),
        inArray(documents.processingStatus, ['pending', 'processing']),
      ),
    )
    .limit(1);
  if (unfinished.length) return;
  await runChecks(tx, applicationId, checks);
  await tx
    .update(applications)
    .set({ status: 'needs_review', updatedAt: new Date() })
    .where(eq(applications.id, applicationId));
  await recordEvent(tx, { applicationId, type: 'status_changed', payload: { from: app.status, to: 'needs_review' } });
}
