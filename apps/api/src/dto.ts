import { and, asc, eq, inArray, isNull } from '@clientflow/db/orm';
import {
  applications,
  crmDeliveries,
  documents,
  extractedFields,
  reviewIssues,
  users,
  type DB,
} from '@clientflow/db';
import type {
  ApplicationDetailDTO,
  ApplicationDTO,
  DocumentDTO,
  ExtractedFieldDTO,
  ReviewIssueDTO,
} from '@clientflow/shared';

type AppRow = typeof applications.$inferSelect;
type DocRow = typeof documents.$inferSelect;

export const toDocumentDTO = (d: DocRow): DocumentDTO => ({
  id: d.id,
  kind: d.kind,
  filename: d.filename,
  mime: d.mime,
  size: d.size,
  uploadStatus: d.uploadStatus,
  processingStatus: d.processingStatus,
  processingError: d.processingError,
  createdAt: d.createdAt.toISOString(),
});

/** Current documents: uploaded and not superseded by a newer upload of the same kind. */
export function currentDocuments(db: DB, applicationId: string) {
  return db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.applicationId, applicationId),
        eq(documents.uploadStatus, 'uploaded'),
        isNull(documents.supersededAt),
      ),
    )
    .orderBy(asc(documents.kind));
}

export async function buildApplicationDTO(db: DB, app: AppRow): Promise<ApplicationDTO> {
  const [client] = await db.select({ name: users.name }).from(users).where(eq(users.id, app.clientUserId));
  const docs = await currentDocuments(db, app.id);
  return {
    id: app.id,
    status: app.status,
    clientName: client?.name ?? '',
    form: {
      legalName: app.legalName,
      email: app.email,
      phone: app.phone,
      dateOfBirth: app.dateOfBirth,
      addressLine1: app.addressLine1,
      addressLine2: app.addressLine2,
      city: app.city,
      region: app.region,
      postalCode: app.postalCode,
      country: app.country,
    },
    infoRequest: app.infoRequest ?? null,
    submittedAt: app.submittedAt?.toISOString() ?? null,
    approvedAt: app.approvedAt?.toISOString() ?? null,
    createdAt: app.createdAt.toISOString(),
    documents: docs.map(toDocumentDTO),
  };
}

export async function buildApplicationDetailDTO(db: DB, app: AppRow): Promise<ApplicationDetailDTO> {
  const base = await buildApplicationDTO(db, app);
  const docIds = base.documents.map((d) => d.id);
  const fields = docIds.length
    ? await db.select().from(extractedFields).where(inArray(extractedFields.documentId, docIds))
    : [];
  const issues = await db
    .select()
    .from(reviewIssues)
    .where(eq(reviewIssues.applicationId, app.id))
    .orderBy(asc(reviewIssues.createdAt));
  return {
    ...base,
    extractedFields: fields.map(
      (f): ExtractedFieldDTO => ({
        id: f.id,
        documentId: f.documentId,
        field: f.field,
        extractedValue: f.extractedValue,
        reviewedValue: f.reviewedValue,
        sourcePage: f.sourcePage,
        sourceText: f.sourceText,
        confidence: f.confidence,
      }),
    ),
    crmDelivery: await crmDeliveryDTO(db, app.id),
    issues: issues.map(
      (i): ReviewIssueDTO => ({
        id: i.id,
        documentId: i.documentId,
        field: i.field,
        code: i.code,
        severity: i.severity,
        message: i.message,
        details: { submitted: i.details.submitted, extracted: i.details.extracted, result: i.details.result },
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
        resolvedByReviewer: Boolean(i.resolvedBy),
      }),
    ),
  };
}

async function crmDeliveryDTO(db: DB, applicationId: string) {
  const [d] = await db.select().from(crmDeliveries).where(eq(crmDeliveries.applicationId, applicationId));
  if (!d) return null;
  return {
    status: d.status,
    attempts: d.attempts,
    nextAttemptAt: d.status === 'retrying' || d.status === 'pending' ? d.nextAttemptAt.toISOString() : null,
    lastError: d.lastError,
    lastStatusCode: d.lastStatusCode,
    crmClientId: d.crmClientId,
    deliveredAt: d.deliveredAt?.toISOString() ?? null,
  };
}
