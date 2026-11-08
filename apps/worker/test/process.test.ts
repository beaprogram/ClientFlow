import { and, eq } from '@clientflow/db/orm';
import { describe, expect, it } from 'vitest';
import {
  api,
  login,
  runWorker,
  schema,
  submitApplication,
  useTestContext,
  workerDeps,
} from '../../api/test/helpers.js';
import { sweepUnsentJobs } from '../../api/src/services/processing.js';
import { processJob } from '../src/process.js';
import type { Extractor } from '../src/extractors/types.js';
import { createStubExtractor } from '../src/extractors/stub.js';

const ctx = useTestContext();

const fieldsFor = (documentId: string) =>
  ctx.db.select().from(schema.extractedFields).where(eq(schema.extractedFields.documentId, documentId));

describe('background processing', () => {
  it('processing the same message twice creates one set of results', async () => {
    const { documentIds } = await submitApplication(ctx);
    const deps = workerDeps(ctx);
    const [first] = ctx.queue.drain();

    expect(await processJob(deps, first!, 1)).toBe('ack');
    expect(await processJob(deps, first!, 2)).toBe('ack'); // duplicate delivery
    expect(await fieldsFor(documentIds[0]!)).toHaveLength(2);

    const started = await ctx.db
      .select()
      .from(schema.events)
      .where(eq(schema.events.type, 'processing_started'));
    expect(started).toHaveLength(1); // the duplicate was dropped at the claim
  });

  it('concurrent duplicate deliveries are claimed only once', async () => {
    const { documentIds } = await submitApplication(ctx);
    const deps = workerDeps(ctx);
    const [msg] = ctx.queue.drain();
    await Promise.all([processJob(deps, msg!, 1), processJob(deps, msg!, 1), processJob(deps, msg!, 1)]);
    expect(await fieldsFor(documentIds[0]!)).toHaveLength(2);
    const jobs = await ctx.db.select().from(schema.processingJobs).where(eq(schema.processingJobs.documentId, documentIds[0]!));
    expect(jobs.map((j) => j.status)).toEqual(['complete']);
  });

  it('reprocessing upserts results and keeps reviewer corrections', async () => {
    const { documentIds } = await submitApplication(ctx);
    await runWorker(ctx);
    const poa = documentIds[1]!;
    await ctx.db
      .update(schema.extractedFields)
      .set({ reviewedValue: 'Corrected address' })
      .where(and(eq(schema.extractedFields.documentId, poa), eq(schema.extractedFields.field, 'address')));
    // Simulate a re-run of a new attempt for the same document.
    const [job] = await ctx.db.insert(schema.processingJobs).values({ documentId: poa, attempt: 2 }).returning();
    await processJob(workerDeps(ctx), { jobId: job!.id }, 1);
    const fields = await fieldsFor(poa);
    expect(fields).toHaveLength(3);
    expect(fields.find((f) => f.field === 'address')!.reviewedValue).toBe('Corrected address');
  });

  it('retries a transient failure automatically', async () => {
    const { applicationId } = await submitApplication(ctx, { idFilename: 'id_flaky.pdf' });
    const outcomes = await runWorker(ctx);
    expect(outcomes).toEqual(['retry', 'ack', 'ack']);
    const [app] = await ctx.db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
    expect(app!.status).toBe('needs_review');
  });

  it('a permanent failure keeps the document, flags it, and can be retried by ops', async () => {
    const { applicationId, documentIds } = await submitApplication(ctx, { idFilename: 'id_fail.pdf' });
    const idDoc = documentIds[0]!;

    expect(await runWorker(ctx)).toEqual(['retry', 'retry', 'ack', 'ack']);

    const [doc] = await ctx.db.select().from(schema.documents).where(eq(schema.documents.id, idDoc));
    expect(doc!.processingStatus).toBe('failed');
    expect(doc!.processingError).toMatch(/Simulated extraction failure/);
    expect(ctx.storage.objects.has(doc!.s3Key)).toBe(true); // original file preserved

    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
    let detail = (await ops('GET', `/api/ops/applications/${applicationId}`)).json();
    expect(detail.status).toBe('needs_review'); // business status not hidden by the technical failure
    expect(detail.issues).toEqual([
      expect.objectContaining({ code: 'processing_failed', severity: 'blocking', documentId: idDoc, resolvedAt: null }),
    ]);
    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(409);

    const list = (await ops('GET', '/api/ops/applications')).json();
    expect(list.items[0]).toMatchObject({ failedDocuments: 1, openIssues: 1 });

    // Ops retries; this time extraction succeeds.
    const retry = await ops('POST', `/api/documents/${idDoc}/reprocess`);
    expect(retry.statusCode).toBe(200);
    expect((await ops('GET', `/api/ops/applications/${applicationId}`)).json().status).toBe('processing');
    const healthy: Extractor = { ...createStubExtractor({ slowMs: 0 }), name: 'stub-healthy', extract: (i) => createStubExtractor({ slowMs: 0 }).extract({ ...i, filename: 'id.pdf' }) };
    expect(await runWorker(ctx, healthy)).toEqual(['ack']);

    detail = (await ops('GET', `/api/ops/applications/${applicationId}`)).json();
    expect(detail.status).toBe('needs_review');
    expect(detail.issues[0].resolvedAt).not.toBeNull();
    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(200);

    const jobs = await ctx.db.select().from(schema.processingJobs).where(eq(schema.processingJobs.documentId, idDoc));
    expect(jobs.map((j) => [j.attempt, j.status]).sort()).toEqual([[1, 'dead'], [2, 'complete']]);
  });

  it('re-sends jobs whose queue send failed', async () => {
    ctx.queue.failNext = 2;
    await submitApplication(ctx);
    expect(ctx.queue.messages).toHaveLength(0);
    expect(await sweepUnsentJobs(ctx.db, ctx.queue, 0)).toBe(2);
    expect(ctx.queue.messages).toHaveLength(2);
    expect(await sweepUnsentJobs(ctx.db, ctx.queue, 0)).toBe(0); // already sent
  });
});
