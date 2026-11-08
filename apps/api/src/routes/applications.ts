import { and, desc, eq, inArray, isNotNull, isNull } from '@clientflow/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { applications, documents, recordEvent, reviewIssues } from '@clientflow/db';
import {
  DOCUMENT_KINDS,
  onboardingDraftSchema,
  onboardingFormSchema,
  type ApplicationStatus,
} from '@clientflow/shared';
import { loadAccessibleApplication, requireClient, requireUser } from '../auth/guards.js';
import { buildApplicationDTO, currentDocuments } from '../dto.js';
import { conflict, fieldErrors, HttpError, parse } from '../errors.js';
import { enqueueDocument } from '../services/processing.js';
import { transition } from '../services/status.js';
import type { Deps } from '../server.js';

/** Statuses in which the client may edit their form and documents. */
export const CLIENT_EDITABLE: ApplicationStatus[] = ['draft', 'awaiting_client'];

const FORM_COLUMNS = [
  'legalName',
  'email',
  'phone',
  'dateOfBirth',
  'addressLine1',
  'addressLine2',
  'city',
  'region',
  'postalCode',
  'country',
] as const;

export const applicationRoutes =
  ({ db, queue }: Deps): FastifyPluginAsync =>
  async (app) => {
    // Client: list own applications (most recent first).
    app.get('/applications', async (req) => {
      const user = requireClient(req);
      const rows = await db
        .select()
        .from(applications)
        .where(eq(applications.clientUserId, user.id))
        .orderBy(desc(applications.createdAt));
      return { items: await Promise.all(rows.map((r) => buildApplicationDTO(db, r))) };
    });

    // Client: start an application. Returns the existing draft if there is one.
    app.post('/applications', async (req, reply) => {
      const user = requireClient(req);
      const [existing] = await db
        .select()
        .from(applications)
        .where(and(eq(applications.clientUserId, user.id), eq(applications.status, 'draft')))
        .limit(1);
      if (existing) return buildApplicationDTO(db, existing);

      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(applications)
          .values({ clientUserId: user.id, email: user.email, legalName: user.name })
          .returning();
        await recordEvent(tx, { applicationId: row!.id, actorUserId: user.id, type: 'application_created' });
        return row!;
      });
      reply.status(201);
      return buildApplicationDTO(db, created);
    });

    app.get<{ Params: { id: string } }>('/applications/:id', async (req) => {
      const user = requireUser(req);
      const row = await loadAccessibleApplication(db, user, req.params.id);
      return buildApplicationDTO(db, row);
    });

    // Client: save form fields (partial saves allowed while editable).
    app.put<{ Params: { id: string } }>('/applications/:id', async (req) => {
      const user = requireClient(req);
      const row = await loadAccessibleApplication(db, user, req.params.id);
      if (!CLIENT_EDITABLE.includes(row.status)) throw conflict('This application can no longer be edited.');
      const body = parse(onboardingDraftSchema, req.body);

      const changed = FORM_COLUMNS.filter((k) => body[k] !== undefined && (body[k] ?? '') !== (row[k] ?? ''));
      if (changed.length === 0) return buildApplicationDTO(db, row);

      const updated = await db.transaction(async (tx) => {
        const [u] = await tx
          .update(applications)
          .set({ ...Object.fromEntries(changed.map((k) => [k, body[k]])), updatedAt: new Date() })
          .where(eq(applications.id, row.id))
          .returning();
        await recordEvent(tx, {
          applicationId: row.id,
          actorUserId: user.id,
          type: 'application_updated',
          payload: { fields: changed },
        });
        return u!;
      });
      return buildApplicationDTO(db, updated);
    });

    // Client: submit (or resubmit after an info request).
    app.post<{ Params: { id: string } }>('/applications/:id/submit', async (req) => {
      const user = requireClient(req);
      const row = await loadAccessibleApplication(db, user, req.params.id);
      if (!CLIENT_EDITABLE.includes(row.status)) throw conflict('This application has already been submitted.');

      const form = onboardingFormSchema.safeParse(Object.fromEntries(FORM_COLUMNS.map((k) => [k, row[k] ?? ''])));
      const docs = await currentDocuments(db, row.id);
      const missingDocuments = DOCUMENT_KINDS.filter((k) => !docs.some((d) => d.kind === k));
      if (!form.success || missingDocuments.length) {
        throw new HttpError(400, 'validation_failed', 'Your application is not complete yet.', {
          fieldErrors: form.success ? {} : fieldErrors(form.error),
          missingDocuments,
        });
      }

      const isResubmission = row.status === 'awaiting_client';
      // On first submission every document is processed; on resubmission only newly uploaded ones.
      const toProcess = isResubmission ? docs.filter((d) => d.processingStatus === 'pending') : docs;

      await db.transaction(async (tx) => {
        if (!isResubmission) {
          await transition(tx, {
            applicationId: row.id,
            from: 'draft',
            to: 'submitted',
            actorUserId: user.id,
            set: { submittedAt: new Date() },
          });
        }
        await recordEvent(tx, {
          applicationId: row.id,
          actorUserId: user.id,
          type: 'application_submitted',
          payload: { resubmission: isResubmission, documentIds: docs.map((d) => d.id) },
        });
        // Status moves to processing before jobs are sent, so a fast worker can't finish first.
        await transition(tx, {
          applicationId: row.id,
          from: isResubmission ? 'awaiting_client' : 'submitted',
          to: toProcess.length ? 'processing' : 'needs_review',
          actorUserId: user.id,
          set: { infoRequest: null },
        });
        // Issues about documents that have since been replaced no longer apply.
        await tx
          .update(reviewIssues)
          .set({ resolvedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(reviewIssues.applicationId, row.id),
              isNull(reviewIssues.resolvedAt),
              inArray(
                reviewIssues.documentId,
                tx
                  .select({ id: documents.id })
                  .from(documents)
                  .where(and(eq(documents.applicationId, row.id), isNotNull(documents.supersededAt))),
              ),
            ),
          );
      });

      for (const d of toProcess) {
        await enqueueDocument(
          db,
          queue,
          { documentId: d.id, applicationId: row.id, actorUserId: user.id, reason: 'submitted' },
          req.log,
        );
      }

      const [fresh] = await db.select().from(applications).where(eq(applications.id, row.id));
      return buildApplicationDTO(db, fresh!);
    });
  };
