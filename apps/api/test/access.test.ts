import { describe, expect, it } from 'vitest';
import { api, login, submitApplication, useTestContext } from './helpers.js';

const ctx = useTestContext();

describe('access control', () => {
  it("prevents one client from seeing another client's application or documents", async () => {
    const { applicationId, documentIds } = await submitApplication(ctx);
    const sam = api(ctx, await login(ctx, 'sam@clientflow.test'));

    expect((await sam('GET', `/api/applications/${applicationId}`)).statusCode).toBe(404);
    expect((await sam('PUT', `/api/applications/${applicationId}`, { city: 'Elsewhere' })).statusCode).toBe(404);
    expect((await sam('POST', `/api/applications/${applicationId}/submit`)).statusCode).toBe(404);
    expect((await sam('GET', `/api/documents/${documentIds[0]}/url`)).statusCode).toBe(404);
    expect((await sam('POST', `/api/applications/${applicationId}/documents`, {
      kind: 'id_document', filename: 'x.pdf', mime: 'application/pdf', size: 10,
    })).statusCode).toBe(404);
    expect((await sam('GET', '/api/applications')).json().items).toEqual([]);
  });

  it('lets the owner and ops view documents', async () => {
    const { cookie, documentIds } = await submitApplication(ctx);
    expect((await api(ctx, cookie)('GET', `/api/documents/${documentIds[0]}/url`)).statusCode).toBe(200);
    const ops = api(ctx, await login(ctx, 'ops@clientflow.test'));
    expect((await ops('GET', `/api/documents/${documentIds[0]}/url`)).json().url).toMatch(/^memory:\/\/get\//);
  });

  it('keeps clients out of ops endpoints and anonymous users out of everything', async () => {
    const { applicationId, documentIds } = await submitApplication(ctx);
    const maya = api(ctx, await login(ctx, 'maya@clientflow.test'));
    expect((await maya('GET', '/api/ops/applications')).statusCode).toBe(403);
    expect((await maya('GET', `/api/ops/applications/${applicationId}/events`)).statusCode).toBe(403);
    expect((await maya('POST', `/api/applications/${applicationId}/approve`)).statusCode).toBe(403);
    expect((await maya('POST', `/api/documents/${documentIds[0]}/reprocess`)).statusCode).toBe(403);

    const anon = api(ctx, null);
    expect((await anon('GET', `/api/applications/${applicationId}`)).statusCode).toBe(401);
    expect((await anon('GET', `/api/documents/${documentIds[0]}/url`)).statusCode).toBe(401);
  });

  it('rejects bad credentials and invalidates sessions on logout', async () => {
    const bad = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'maya@clientflow.test', password: 'nope' } });
    expect(bad.statusCode).toBe(401);
    const cookie = await login(ctx, 'maya@clientflow.test');
    const call = api(ctx, cookie);
    expect((await call('GET', '/api/auth/me')).statusCode).toBe(200);
    await call('POST', '/api/auth/logout');
    expect((await call('GET', '/api/auth/me')).statusCode).toBe(401);
  });
});
