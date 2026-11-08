import { describe, expect, it } from 'vitest';
import { api, login, runWorker, submitApplication, useTestContext } from './helpers.js';

const ctx = useTestContext();

describe('end-to-end journey: submit → process → review → approve', () => {
  it('moves a clean application through every stage and records history', async () => {
    const { applicationId, cookie: mayaCookie } = await submitApplication(ctx);

    const mine = await api(ctx, mayaCookie)('GET', `/api/applications/${applicationId}`);
    expect(mine.json().status).toBe('processing');
    expect(ctx.queue.messages).toHaveLength(2);

    await runWorker(ctx);

    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
    const list = await ops('GET', '/api/ops/applications?status=needs_review');
    expect(list.json().items.map((i: { id: string }) => i.id)).toEqual([applicationId]);

    const detail = (await ops('GET', `/api/ops/applications/${applicationId}`)).json();
    expect(detail.status).toBe('needs_review');
    expect(detail.documents.every((d: { processingStatus: string }) => d.processingStatus === 'complete')).toBe(true);
    expect(detail.extractedFields).toHaveLength(5); // id: name+date, poa: name+address+date

    // Correct a field; the extracted value is preserved.
    const poa = detail.documents.find((d: { kind: string }) => d.kind === 'proof_of_address');
    const fix = await ops('PUT', `/api/review/documents/${poa.id}/fields/address`, {
      reviewedValue: '742 Evergreen Terrace, Springfield, OR 97403, USA',
    });
    expect(fix.statusCode).toBe(200);
    const field = fix.json().extractedFields.find((f: { field: string; documentId: string }) => f.field === 'address');
    expect(field.extractedValue).toBe('742 Evergreen Terrace, Springfield, OR 97403, United States');
    expect(field.reviewedValue).toBe('742 Evergreen Terrace, Springfield, OR 97403, USA');

    await ops('POST', `/api/applications/${applicationId}/notes`, { body: 'Checked against ID.' });
    const approved = await ops('POST', `/api/applications/${applicationId}/approve`);
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('approved');

    const events = (await ops('GET', `/api/ops/applications/${applicationId}/events`)).json().items;
    const types = events.map((e: { type: string }) => e.type);
    expect(types).toEqual(
      expect.arrayContaining([
        'application_created',
        'application_updated',
        'document_uploaded',
        'application_submitted',
        'processing_queued',
        'processing_started',
        'processing_completed',
        'field_corrected',
        'note_added',
        'application_approved',
      ]),
    );
    const statuses = events
      .filter((e: { type: string }) => e.type === 'status_changed')
      .map((e: { payload: { to: string } }) => e.payload.to);
    expect(statuses).toEqual(['submitted', 'processing', 'needs_review', 'approved']);

    const correction = events.find((e: { type: string }) => e.type === 'field_corrected');
    expect(correction.actor.name).toBe('Olivia Ortiz');
    expect(correction.payload).toMatchObject({
      field: 'address',
      previousValue: '742 Evergreen Terrace, Springfield, OR 97403, United States',
      newValue: '742 Evergreen Terrace, Springfield, OR 97403, USA',
    });
  });

  it('supports requesting information and a client resubmission', async () => {
    const { applicationId, cookie } = await submitApplication(ctx, { poaFilename: 'poa_mismatch.pdf' });
    await runWorker(ctx);
    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));

    const req = await ops('POST', `/api/applications/${applicationId}/request-info`, {
      message: 'Please upload a proof of address showing your current address.',
      documentKinds: ['proof_of_address'],
    });
    expect(req.json().status).toBe('awaiting_client');

    const client = api(ctx, cookie);
    const seen = (await client('GET', `/api/applications/${applicationId}`)).json();
    expect(seen.infoRequest.documentKinds).toEqual(['proof_of_address']);

    // Client uploads a replacement and resubmits; only the new document is processed.
    const { uploadDocument } = await import('./helpers.js');
    const newDoc = await uploadDocument(ctx, cookie, applicationId, 'proof_of_address', 'poa_new.pdf');
    const resub = await client('POST', `/api/applications/${applicationId}/submit`);
    expect(resub.json().status).toBe('processing');
    expect(ctx.queue.messages.map((m) => m.documentId)).toEqual([newDoc]);
    expect(resub.json().documents.map((d: { id: string }) => d.id)).toContain(newDoc);
    expect(resub.json().infoRequest).toBeNull();

    await runWorker(ctx);
    const detail = (await ops('GET', `/api/ops/applications/${applicationId}`)).json();
    expect(detail.status).toBe('needs_review');
    expect(detail.documents).toHaveLength(2);
  });
});
