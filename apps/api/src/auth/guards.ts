import { eq } from '@clientflow/db/orm';
import type { FastifyRequest } from 'fastify';
import { applications, documents, type DB } from '@clientflow/db';
import type { SessionUser } from '@clientflow/shared';
import { forbidden, HttpError, notFound } from '../errors.js';

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'unauthenticated', 'Please sign in.');
  return req.user;
}

export function requireOps(req: FastifyRequest): SessionUser {
  const user = requireUser(req);
  if (user.role !== 'ops') throw forbidden();
  return user;
}

export function requireClient(req: FastifyRequest): SessionUser {
  const user = requireUser(req);
  if (user.role !== 'client') throw forbidden();
  return user;
}

/**
 * Loads an application the user may access. Clients only see their own; a
 * client asking for someone else's gets 404 so existence isn't revealed.
 */
export async function loadAccessibleApplication(db: DB, user: SessionUser, applicationId: string) {
  if (!isUuid(applicationId)) throw notFound('Application');
  const [app] = await db.select().from(applications).where(eq(applications.id, applicationId)).limit(1);
  if (!app) throw notFound('Application');
  if (user.role === 'client' && app.clientUserId !== user.id) throw notFound('Application');
  return app;
}

export async function loadAccessibleDocument(db: DB, user: SessionUser, documentId: string) {
  if (!isUuid(documentId)) throw notFound('Document');
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!doc) throw notFound('Document');
  const app = await loadAccessibleApplication(db, user, doc.applicationId).catch(() => {
    throw notFound('Document');
  });
  return { doc, app };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID_RE.test(s);
