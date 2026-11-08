import { and, eq } from '@clientflow/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { applications, checkOptionsFromEnv, extractedFields, queueCrmDelivery, recordEvent, reviewIssues, runChecks } from '@clientflow/db';
import {
  EXTRACTED_FIELD_NAMES,
  fieldCorrectionSchema,
  noteSchema,
  requestInfoSchema,
  type ExtractedFieldName,
} from '@clientflow/shared';
import { loadAccessibleApplication, loadAccessibleDocument, requireOps } from '../auth/guards.js';
import { buildApplicationDetailDTO, currentDocuments } from '../dto.js';
import { conflict, notFound, parse } from '../errors.js';
import { transition } from '../services/status.js';
import type { Deps } from '../server.js';
import { openIssueFilter } from './ops.js';

export const reviewRoutes =
  ({ db }: Deps): FastifyPluginAsync =>
  async (app) => {
    /**
     * Correct an extracted field, or enter it manually if extraction didn't produce it.
     * The original extracted value is never overwritten; history records old and new values.
     */
    app.put<{ Params: { documentId: string; field: string } }>(
      '/review/documents/:documentId/fields/:field',
      async (req) => {
        const user = requireOps(req);
        const field = req.params.field as ExtractedFieldName;
        if (!EXTRACTED_FIELD_NAMES.includes(field)) throw notFound('Field');
        const { doc, app: application } = await loadAccessibleDocument(db, user, req.params.documentId);
        if (application.status !== 'needs_review') throw conflict('Fields can only be corrected while the application needs review.');
        if (doc.supersededAt) throw conflict('This document has been replaced.');
        const { reviewedValue } = parse(fieldCorrectionSchema, req.body);

        await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(extractedFields)
            .where(and(eq(extractedFields.documentId, doc.id), eq(extractedFields.field, field)));
          const previousValue = existing ? (existing.reviewedValue ?? existing.extractedValue) : null;
          if (previousValue === reviewedValue) return;

          await tx
            .insert(extractedFields)
            .values({ documentId: doc.id, field, reviewedValue, reviewedBy: user.id, reviewedAt: new Date() })
            .onConflictDoUpdate({
              target: [extractedFields.documentId, extractedFields.field],
              set: { reviewedValue, reviewedBy: user.id, reviewedAt: new Date(), updatedAt: new Date() },
            });
          await recordEvent(tx, {
            applicationId: application.id,
            actorUserId: user.id,
            type: 'field_corrected',
            payload: {
              documentId: doc.id,
              documentKind: doc.kind,
              field,
              extractedValue: existing?.extractedValue ?? null,
              previousValue,
              newValue: reviewedValue,
            },
          });
          // A correction can resolve (or raise) mismatches; re-run the checks in the same transaction.
          await runChecks(tx, application.id, { ...checkOptionsFromEnv(), actorUserId: user.id });
        });
        return buildApplicationDetailDTO(db, application);
      },
    );

    app.post<{ Params: { id: string }; Body: { note?: string } }>('/review/issues/:id/resolve', async (req) => {
      const user = requireOps(req);
      const [issue] = await db.select().from(reviewIssues).where(eq(reviewIssues.id, req.params.id)).limit(1);
      if (!issue) throw notFound('Issue');
      const application = await loadAccessibleApplication(db, user, issue.applicationId);
      if (application.status !== 'needs_review') throw conflict('Issues can only be resolved while the application needs review.');
      if (!issue.resolvedAt) {
        const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 4000) : undefined;
        await db.transaction(async (tx) => {
          await tx
            .update(reviewIssues)
            .set({ resolvedAt: new Date(), resolvedBy: user.id, updatedAt: new Date() })
            .where(eq(reviewIssues.id, issue.id));
          await recordEvent(tx, {
            applicationId: application.id,
            actorUserId: user.id,
            type: 'issue_resolved',
            payload: { issueId: issue.id, code: issue.code, message: issue.message, note },
          });
        });
      }
      return buildApplicationDetailDTO(db, application);
    });

    app.post<{ Params: { id: string } }>('/applications/:id/notes', async (req, reply) => {
      const user = requireOps(req);
      const application = await loadAccessibleApplication(db, user, req.params.id);
      const { body } = parse(noteSchema, req.body);
      await recordEvent(db, { applicationId: application.id, actorUserId: user.id, type: 'note_added', payload: { body } });
      reply.status(201);
      return { ok: true };
    });

    app.post<{ Params: { id: string } }>('/applications/:id/request-info', async (req) => {
      const user = requireOps(req);
      const application = await loadAccessibleApplication(db, user, req.params.id);
      const body = parse(requestInfoSchema, req.body);
      await db.transaction(async (tx) => {
        await recordEvent(tx, {
          applicationId: application.id,
          actorUserId: user.id,
          type: 'info_requested',
          payload: { message: body.message, documentKinds: body.documentKinds },
        });
        await transition(tx, {
          applicationId: application.id,
          from: 'needs_review',
          to: 'awaiting_client',
          actorUserId: user.id,
          set: { infoRequest: { message: body.message, documentKinds: body.documentKinds } },
        });
      });
      const [fresh] = await db.select().from(applications).where(eq(applications.id, application.id));
      return buildApplicationDetailDTO(db, fresh!);
    });

    app.post<{ Params: { id: string } }>('/applications/:id/approve', async (req) => {
      const user = requireOps(req);
      const application = await loadAccessibleApplication(db, user, req.params.id);
      if (application.status !== 'needs_review') throw conflict('Only applications that need review can be approved.');

      const blocking = await db
        .select({ id: reviewIssues.id, message: reviewIssues.message })
        .from(reviewIssues)
        .where(and(openIssueFilter(application.id), eq(reviewIssues.severity, 'blocking')));
      if (blocking.length) {
        throw conflict('Resolve all blocking issues before approving.', { blockingIssues: blocking });
      }
      const docs = await currentDocuments(db, application.id);
      const unprocessed = docs.filter((d) => d.processingStatus === 'pending' || d.processingStatus === 'processing');
      if (unprocessed.length) throw conflict('Some documents are still being processed.');

      await db.transaction(async (tx) => {
        await transition(tx, {
          applicationId: application.id,
          from: 'needs_review',
          to: 'approved',
          actorUserId: user.id,
          set: { approvedBy: user.id, approvedAt: new Date() },
        });
        await recordEvent(tx, {
          applicationId: application.id,
          actorUserId: user.id,
          type: 'application_approved',
          payload: { documentIds: docs.map((d) => d.id) },
        });
        // Outbox: the CRM delivery is recorded atomically with the approval and sent by the worker.
        await queueCrmDelivery(tx, application.id, user.id);
      });
      const [fresh] = await db.select().from(applications).where(eq(applications.id, application.id));
      return buildApplicationDetailDTO(db, fresh!);
    });
  };

