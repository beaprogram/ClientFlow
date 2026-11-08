import { eq } from '@clientflow/db/orm';
import { describe, expect, it } from 'vitest';
import { api, login, runWorker, schema, submitApplication, uploadDocument, useTestContext, VALID_FORM } from './helpers.js';

const ctx = useTestContext();

describe('form and upload validation', () => {
  it('explains which fields and documents are missing on submit', async () => {
    const cookie = await login(ctx, 'maya@clientflow.test');
    const call = api(ctx, cookie);
    const id = (await call('POST', '/api/applications')).json().id;
    await call('PUT', `/api/applications/${id}`, { ...VALID_FORM, email: '' });
    await uploadDocument(ctx, cookie, id, 'id_document');

    const res = await call('POST', `/api/applications/${id}/submit`);
    expect(res.statusCode).toBe(400);
    expect(res.json().fieldErrors.email).toBe('Enter your email address.');
    expect(res.json().missingDocuments).toEqual(['proof_of_address']);
  });

  it('rejects unsupported file types and oversize files before upload', async () => {
    const call = api(ctx, await login(ctx, 'maya@clientflow.test'));
    const id = (await call('POST', '/api/applications')).json().id;
    const exe = await call('POST', `/api/applications/${id}/documents`, { kind: 'id_document', filename: 'a.exe', mime: 'application/x-msdownload', size: 100 });
    expect(exe.statusCode).toBe(400);
    expect(exe.json().fieldErrors.mime).toMatch(/PDF, JPEG or PNG/);
    const big = await call('POST', `/api/applications/${id}/documents`, { kind: 'id_document', filename: 'a.pdf', mime: 'application/pdf', size: 50 * 1024 * 1024 });
    expect(big.json().fieldErrors.size).toMatch(/10 MB/);
  });

  it('refuses to confirm an upload whose stored object does not match', async () => {
    const call = api(ctx, await login(ctx, 'maya@clientflow.test'));
    const id = (await call('POST', '/api/applications')).json().id;
    const { documentId, uploadUrl } = (await call('POST', `/api/applications/${id}/documents`, { kind: 'id_document', filename: 'a.pdf', mime: 'application/pdf', size: 999 })).json();
    expect((await call('POST', `/api/documents/${documentId}/complete`)).json().error).toBe('upload_missing');
    ctx.storage.put(uploadUrl.replace('memory://put/', ''), new Uint8Array(10), 'application/pdf');
    expect((await call('POST', `/api/documents/${documentId}/complete`)).json().error).toBe('upload_mismatch');
  });

  it('keeps one current document per kind when a client replaces a file', async () => {
    const cookie = await login(ctx, 'maya@clientflow.test');
    const call = api(ctx, cookie);
    const id = (await call('POST', '/api/applications')).json().id;
    const first = await uploadDocument(ctx, cookie, id, 'id_document', 'first.pdf');
    const second = await uploadDocument(ctx, cookie, id, 'id_document', 'second.pdf');
    const docs = (await call('GET', `/api/applications/${id}`)).json().documents;
    expect(docs.map((d: { id: string }) => d.id)).toEqual([second]);
    const [old] = await ctx.db.select().from(schema.documents).where(eq(schema.documents.id, first));
    expect(old!.supersededAt).not.toBeNull(); // kept for history
  });

  it('does not let a client edit after submission', async () => {
    const { applicationId, cookie } = await submitApplication(ctx);
    const res = await api(ctx, cookie)('PUT', `/api/applications/${applicationId}`, { city: 'Changed' });
    expect(res.statusCode).toBe(409);
  });
});

describe('approval rules', () => {
  it('blocks approval while a blocking issue is open, then allows it once resolved', async () => {
    const { applicationId } = await submitApplication(ctx);
    await runWorker(ctx);
    const [issue] = await ctx.db
      .insert(schema.reviewIssues)
      .values({ applicationId, code: 'address_mismatch', severity: 'blocking', message: 'Address differs.' })
      .returning();

    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
    const blocked = await ops('POST', `/api/applications/${applicationId}/approve`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().blockingIssues).toHaveLength(1);

    await ops('POST', `/api/review/issues/${issue!.id}/resolve`, { note: 'Client moved; confirmed by phone.' });
    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(200);
  });

  it('cannot approve before documents are processed', async () => {
    const { applicationId } = await submitApplication(ctx);
    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
    expect((await ops('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(409);
  });

  it('searches and filters the dashboard', async () => {
    await submitApplication(ctx);
    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
    expect((await ops('GET', '/api/ops/applications?q=chen')).json().total).toBe(1);
    expect((await ops('GET', '/api/ops/applications?q=nobody')).json().total).toBe(0);
    expect((await ops('GET', '/api/ops/applications?status=approved')).json().total).toBe(0);
    expect((await ops('GET', '/api/ops/applications?status=processing')).json().total).toBe(1);
  });
});
