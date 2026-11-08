import { eq } from '@clientflow/db/orm';
import { describe, expect, it } from 'vitest';
import { createStubExtractor } from '../../worker/src/extractors/stub.js';
import { PermanentExtractionError, type Extractor } from '../../worker/src/extractors/types.js';
import { processJob } from '../../worker/src/process.js';
import { api, login, runWorker, schema, submitApplication, useTestContext, workerDeps } from './helpers.js';

const ctx = useTestContext();
const stub = createStubExtractor({ slowMs: 0 });
const FORM_ADDRESS = '742 Evergreen Terrace, Springfield, OR 97403, United States';

type Issue = { id: string; code: string; severity: string; documentId: string | null; field: string | null; resolvedAt: string | null; resolvedByReviewer: boolean; details: { submitted?: string; extracted?: string } };

async function opsView(applicationId: string) {
  const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
  const detail = async () => (await ops('GET', `/api/ops/applications/${applicationId}`)).json();
  return { ops, detail, open: async () => ((await detail()).issues as Issue[]).filter((i) => !i.resolvedAt) };
}

describe('review checks', () => {
  it('a clean application has no issues', async () => {
    const { applicationId } = await submitApplication(ctx);
    await runWorker(ctx);
    const { detail } = await opsView(applicationId);
    const d = await detail();
    expect(d.status).toBe('needs_review');
    expect(d.issues).toEqual([]);
  });

  it('flags an address mismatch, blocks approval, and resolves it automatically after a correction', async () => {
    const { applicationId, documentIds } = await submitApplication(ctx, { poaFilename: 'poa_mismatch.pdf' });
    await runWorker(ctx);
    const { ops, open } = await opsView(applicationId);

    const [issue] = await open();
    expect(issue).toMatchObject({
      code: 'address_mismatch',
      severity: 'blocking',
      documentId: documentIds[1],
      field: 'address',
      details: { submitted: FORM_ADDRESS, extracted: '1200 Harbor Boulevard, Apt 4B, Portland, OR 97201, United States' },
    });
    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(409);

    // Reviewer determines the extraction was wrong and corrects it; formatting differences are tolerated.
    await ops('PUT', `/api/review/documents/${documentIds[1]}/fields/address`, { reviewedValue: '742 EVERGREEN TER, SPRINGFIELD, OREGON 97403' });
    expect(await open()).toEqual([]);
    const after = (await (await opsView(applicationId)).detail()).issues as Issue[];
    expect(after[0]).toMatchObject({ resolvedByReviewer: false });

    const events = (await ops('GET', `/api/ops/applications/${applicationId}/events`)).json().items as { type: string; payload: { autoResolved: { code: string }[] } }[];
    const checks = events.filter((e) => e.type === 'checks_completed');
    expect(checks).toHaveLength(2);
    expect(checks[1]!.payload.autoResolved[0]!.code).toBe('address_mismatch');

    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(200);
  });

  it('does not reopen an issue a reviewer accepted, unless the values change', async () => {
    const { applicationId, documentIds } = await submitApplication(ctx, { poaFilename: 'poa_mismatch.pdf' });
    await runWorker(ctx);
    const { ops, open } = await opsView(applicationId);
    const [issue] = await open();
    await ops('POST', `/api/review/issues/${issue!.id}/resolve`, { note: 'Client moved last month; confirmed by phone.' });

    // An unrelated correction re-runs the checks; the accepted mismatch stays resolved.
    await ops('PUT', `/api/review/documents/${documentIds[0]}/fields/document_date`, { reviewedValue: '2022-06-16' });
    expect(await open()).toEqual([]);

    // A new, different address value is a new finding.
    await ops('PUT', `/api/review/documents/${documentIds[1]}/fields/address`, { reviewedValue: '9 Elm Street, Salem, OR 97301' });
    const reopened = await open();
    expect(reopened).toHaveLength(1);
    expect(reopened[0]!.details.extracted).toBe('9 Elm Street, Salem, OR 97301');
  });

  it('flags a stale proof of address using the configured recency window', async () => {
    const { applicationId } = await submitApplication(ctx, { poaFilename: 'poa_stale.pdf' });
    await runWorker(ctx);
    const { open } = await opsView(applicationId);
    expect((await open()).map((i) => [i.code, i.severity])).toEqual([['document_stale', 'blocking']]);
  });

  it('accepts an older proof of address when the window is longer', async () => {
    const { applicationId } = await submitApplication(ctx, { poaFilename: 'poa_stale.pdf' });
    const deps = { ...workerDeps(ctx), checks: { proofOfAddressMaxAgeDays: 365 } };
    for (const msg of ctx.queue.drain()) await processJob(deps, msg, 1);
    const { open } = await opsView(applicationId);
    expect(await open()).toEqual([]);
  });

  it('raises a missing-field issue that manual entry resolves', async () => {
    const { applicationId, documentIds } = await submitApplication(ctx, { idFilename: 'id_missing.pdf' });
    await runWorker(ctx);
    const { ops, open } = await opsView(applicationId);
    expect((await open()).map((i) => [i.code, i.field])).toEqual([['field_missing', 'name']]);
    await ops('PUT', `/api/review/documents/${documentIds[0]}/fields/name`, { reviewedValue: 'MAYA CHEN' });
    expect(await open()).toEqual([]);
  });

  it('reports low confidence and near-matches as warnings that do not block approval', async () => {
    const { applicationId } = await submitApplication(ctx, { idFilename: 'id_lowconf.pdf' });
    // Form says "Maya Lin Chen"; the document says "Maya Chen" (middle name missing).
    await ctx.db.update(schema.applications).set({ legalName: 'Maya Lin Chen' }).where(eq(schema.applications.id, applicationId));
    const plainName: Extractor = {
      name: 'stub',
      extract: (i) => stub.extract({ ...i, hints: { ...i.hints, legalName: 'Maya Chen' } }),
    };
    await runWorker(ctx, plainName);
    const { ops, open } = await opsView(applicationId);
    const issues = await open();
    expect(issues.every((i) => i.severity === 'warning')).toBe(true);
    expect(issues.map((i) => i.code).sort()).toEqual(['low_confidence', 'name_mismatch', 'name_mismatch']);
    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(200);
  });

  it('fails a permanent extraction error on the first delivery', async () => {
    const { applicationId } = await submitApplication(ctx);
    const refusing: Extractor = { name: 'refuses', extract: async () => { throw new PermanentExtractionError('declined'); } };
    const outcomes = await runWorker(ctx, refusing);
    expect(outcomes).toEqual(['ack', 'ack']); // no retries
    const { open } = await opsView(applicationId);
    expect((await open()).map((i) => i.code)).toEqual(['processing_failed', 'processing_failed']);
  });

});
