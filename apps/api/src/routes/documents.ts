import { randomUUID } from 'node:crypto';
import { and, eq, isNull, ne } from '@clientflow/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { documents, recordEvent } from '@clientflow/db';
import { uploadRequestSchema } from '@clientflow/shared';
import {
  loadAccessibleApplication,
  loadAccessibleDocument,
  requireClient,
  requireOps,
  requireUser,
} from '../auth/guards.js';
import { toDocumentDTO } from '../dto.js';
import { conflict, HttpError, parse } from '../errors.js';
import { enqueueDocument } from '../services/processing.js';
import { transition } from '../services/status.js';
import type { Deps } from '../server.js';
import { CLIENT_EDITABLE } from './applications.js';

export const documentRoutes =
  ({ db, storage, queue }: Deps): FastifyPluginAsync =>
  async (app) => {
    // Client: request a presigned upload URL. The file goes straight to private S3.
    app.post<{ Params: { id: string } }>('/applications/:id/documents', async (req, reply) => {
      const user = requireClient(req);
      const application = await loadAccessibleApplication(db, user, req.params.id);
      if (!CLIENT_EDITABLE.includes(application.status)) {
        throw conflict('Documents can no longer be changed for this application.');
      }
      const body = parse(uploadRequestSchema, req.body);
      const id = randomUUID();
      const s3Key = `applications/${application.id}/${id}`;
      await db.insert(documents).values({
        id,
        applicationId: application.id,
        kind: body.kind,
        s3Key,
        filename: body.filename,
        mime: body.mime,
        size: body.size,
      });
      const uploadUrl = await storage.presignPut(s3Key, body.mime, body.size);
      reply.status(201);
      return { documentId: id, uploadUrl, headers: { 'Content-Type': body.mime } };
    });

    // Client: confirm an upload finished. We verify the object really exists and matches.
    app.post<{ Params: { id: string } }>('/documents/:id/complete', async (req) => {
      const user = requireClient(req);
      const { doc, app: application } = await loadAccessibleDocument(db, user, req.params.id);
      if (doc.uploadStatus === 'uploaded') return toDocumentDTO(doc);
      if (!CLIENT_EDITABLE.includes(application.status)) {
        throw conflict('Documents can no longer be changed for this application.');
      }

      const info = await storage.head(doc.s3Key);
      if (!info) throw new HttpError(400, 'upload_missing', 'We could not find the uploaded file. Please try again.');
      if (info.size !== doc.size || (info.contentType && info.contentType !== doc.mime)) {
        await storage.delete(doc.s3Key);
        await db.delete(documents).where(eq(documents.id, doc.id));
        throw new HttpError(400, 'upload_mismatch', 'The uploaded file did not match what was expected. Please try again.');
      }

      const updated = await db.transaction(async (tx) => {
        const superseded = await tx
          .update(documents)
          .set({ supersededAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(documents.applicationId, application.id),
              eq(documents.kind, doc.kind),
              eq(documents.uploadStatus, 'uploaded'),
              isNull(documents.supersededAt),
              ne(documents.id, doc.id),
            ),
          )
          .returning({ id: documents.id });
        const [u] = await tx
          .update(documents)
          .set({ uploadStatus: 'uploaded', updatedAt: new Date() })
          .where(eq(documents.id, doc.id))
          .returning();
        await recordEvent(tx, {
          applicationId: application.id,
          actorUserId: user.id,
          type: superseded.length ? 'document_replaced' : 'document_uploaded',
          payload: {
            documentId: doc.id,
            kind: doc.kind,
            filename: doc.filename,
            size: doc.size,
            replacedDocumentId: superseded[0]?.id,
          },
        });
        return u!;
      });
      return toDocumentDTO(updated);
    });

    // Any authorized user: short-lived URL to view a document.
    app.get<{ Params: { id: string } }>('/documents/:id/url', async (req) => {
      const user = requireUser(req);
      const { doc } = await loadAccessibleDocument(db, user, req.params.id);
      if (doc.uploadStatus !== 'uploaded') throw conflict('This document has not finished uploading.');
      return { url: await storage.presignGet(doc.s3Key, doc.filename, doc.mime), expiresInSeconds: 300 };
    });

    // Ops: retry processing for a failed document.
    app.post<{ Params: { id: string } }>('/documents/:id/reprocess', async (req) => {
      const user = requireOps(req);
      const { doc, app: application } = await loadAccessibleDocument(db, user, req.params.id);
      if (doc.uploadStatus !== 'uploaded' || doc.supersededAt) throw conflict('Only current documents can be reprocessed.');
      if (doc.processingStatus !== 'failed') throw conflict('Only documents whose processing failed can be retried.');
      if (application.status === 'approved') throw conflict('This application is already approved.');

      if (application.status === 'needs_review') {
        await db.transaction((tx) =>
          transition(tx, { applicationId: application.id, from: 'needs_review', to: 'processing', actorUserId: user.id }),
        );
      }
      const jobId = await enqueueDocument(
        db,
        queue,
        { documentId: doc.id, applicationId: application.id, actorUserId: user.id, reason: 'retry' },
        req.log,
      );
      return { jobId };
    });
  };
