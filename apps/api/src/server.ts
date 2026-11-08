import cookie from '@fastify/cookie';
import Fastify, { type FastifyServerOptions } from 'fastify';
import type { DB } from '@clientflow/db';
import type { SessionUser } from '@clientflow/shared';
import { resolveSessionUser, SESSION_COOKIE } from './auth/session.js';
import { HttpError } from './errors.js';
import { applicationRoutes } from './routes/applications.js';
import { authRoutes } from './routes/auth.js';
import { crmRoutes } from './routes/crm.js';
import { documentRoutes } from './routes/documents.js';
import { opsRoutes } from './routes/ops.js';
import { reviewRoutes } from './routes/review.js';
import type { Queue } from './services/queue.js';
import type { Storage } from './services/storage.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export interface Deps {
  db: DB;
  storage: Storage;
  queue: Queue;
  secureCookies: boolean;
}

export async function buildServer(deps: Deps, opts: FastifyServerOptions = {}) {
  const app = Fastify(opts);
  await app.register(cookie);

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    req.user = await resolveSessionUser(deps.db, req.cookies[SESSION_COOKIE]);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, ...err.details });
    }
    const { statusCode: status, message } = err as { statusCode?: number; message?: string };
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: 'bad_request', message: message ?? 'Bad request.' });
    }
    req.log.error({ err }, 'Unhandled error');
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong. Please try again.' });
  });

  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes(deps), { prefix: '/api' });
  await app.register(applicationRoutes(deps), { prefix: '/api' });
  await app.register(documentRoutes(deps), { prefix: '/api' });
  await app.register(opsRoutes(deps), { prefix: '/api' });
  await app.register(reviewRoutes(deps), { prefix: '/api' });
  await app.register(crmRoutes(deps), { prefix: '/api' });
  return app;
}
