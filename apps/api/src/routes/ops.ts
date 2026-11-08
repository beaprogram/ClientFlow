import { and, asc, count, desc, eq, ilike, isNull, ne, or, sql } from '@clientflow/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { applications, crmDeliveries, documents, events, reviewIssues, users } from '@clientflow/db';
import { opsListQuerySchema, type EventDTO, type OpsListItemDTO } from '@clientflow/shared';
import { loadAccessibleApplication, requireOps } from '../auth/guards.js';
import { buildApplicationDetailDTO } from '../dto.js';
import { parse } from '../errors.js';
import type { Deps } from '../server.js';

export const opsRoutes =
  ({ db }: Deps): FastifyPluginAsync =>
  async (app) => {
    app.get('/ops/applications', async (req) => {
      requireOps(req);
      const q = parse(opsListQuerySchema, req.query);

      const openIssues = sql<number>`(
        select count(*)::int from ${reviewIssues}
        where ${reviewIssues.applicationId} = ${applications.id} and ${reviewIssues.resolvedAt} is null
      )`;
      const failedDocuments = sql<number>`(
        select count(*)::int from ${documents}
        where ${documents.applicationId} = ${applications.id}
          and ${documents.uploadStatus} = 'uploaded'
          and ${documents.supersededAt} is null
          and ${documents.processingStatus} = 'failed'
      )`;

      const term = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
      const where = and(
        q.status ? eq(applications.status, q.status) : ne(applications.status, 'draft'),
        q.crm ? eq(crmDeliveries.status, q.crm) : undefined,
        term ? or(ilike(applications.legalName, term), ilike(applications.email, term), ilike(users.name, term)) : undefined,
      );

      const [rows, [totalRow]] = await Promise.all([
        db
          .select({
            id: applications.id,
            clientName: sql<string>`coalesce(${applications.legalName}, ${users.name})`,
            email: applications.email,
            status: applications.status,
            submittedAt: applications.submittedAt,
            openIssues,
            failedDocuments,
            crmStatus: crmDeliveries.status,
          })
          .from(applications)
          .innerJoin(users, eq(users.id, applications.clientUserId))
          .leftJoin(crmDeliveries, eq(crmDeliveries.applicationId, applications.id))
          .where(where)
          .orderBy(sql`${applications.submittedAt} desc nulls last`, desc(applications.createdAt))
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        db
          .select({ total: count() })
          .from(applications)
          .innerJoin(users, eq(users.id, applications.clientUserId))
          .leftJoin(crmDeliveries, eq(crmDeliveries.applicationId, applications.id))
          .where(where),
      ]);

      return {
        items: rows.map(
          (r): OpsListItemDTO => ({ ...r, submittedAt: r.submittedAt?.toISOString() ?? null }),
        ),
        total: totalRow?.total ?? 0,
        page: q.page,
        pageSize: q.pageSize,
      };
    });

    app.get<{ Params: { id: string } }>('/ops/applications/:id', async (req) => {
      const user = requireOps(req);
      const row = await loadAccessibleApplication(db, user, req.params.id);
      return buildApplicationDetailDTO(db, row);
    });

    app.get<{ Params: { id: string } }>('/ops/applications/:id/events', async (req) => {
      const user = requireOps(req);
      const row = await loadAccessibleApplication(db, user, req.params.id);
      const rows = await db
        .select({
          id: events.id,
          type: events.type,
          payload: events.payload,
          createdAt: events.createdAt,
          actorId: users.id,
          actorName: users.name,
        })
        .from(events)
        .leftJoin(users, eq(users.id, events.actorUserId))
        .where(eq(events.applicationId, row.id))
        .orderBy(asc(events.seq));
      return {
        items: rows.map(
          (e): EventDTO => ({
            id: e.id,
            type: e.type,
            payload: e.payload,
            createdAt: e.createdAt.toISOString(),
            actor: e.actorId ? { id: e.actorId, name: e.actorName ?? '' } : null,
          }),
        ),
      };
    });
  };

/** Unresolved issues for an application. */
export const openIssueFilter = (applicationId: string) =>
  and(eq(reviewIssues.applicationId, applicationId), isNull(reviewIssues.resolvedAt));
