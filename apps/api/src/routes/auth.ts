import { verify } from '@node-rs/argon2';
import { eq } from '@clientflow/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { users } from '@clientflow/db';
import { loginSchema } from '@clientflow/shared';
import { createSession, destroySession } from '../auth/session.js';
import { requireUser } from '../auth/guards.js';
import { HttpError, parse } from '../errors.js';
import type { Deps } from '../server.js';

export const authRoutes =
  ({ db, secureCookies }: Deps): FastifyPluginAsync =>
  async (app) => {
    app.post('/auth/login', async (req, reply) => {
      const body = parse(loginSchema, req.body);
      const [user] = await db.select().from(users).where(eq(users.email, body.email.toLowerCase())).limit(1);
      const ok = user ? await verify(user.passwordHash, body.password) : false;
      if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'Email or password is incorrect.');
      await createSession(db, reply, user.id, secureCookies);
      return { user: { id: user.id, email: user.email, name: user.name, role: user.role } };
    });

    app.post('/auth/logout', async (req, reply) => {
      await destroySession(db, req, reply);
      return { ok: true };
    });

    app.get('/auth/me', async (req) => ({ user: requireUser(req) }));
  };
