import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from './client.js';
import { recordEvent } from './events.js';
import { applications, crmDeliveries, documents, extractedFields, users } from './schema.js';

/** The record ClientFlow sends to the CRM, captured at approval time. */
export interface CrmClientPayload {
  externalRef: string;
  fullName: string;
  email: string;
  phone: string;
  dateOfBirth: string;
  address: { line1: string; line2: string | null; city: string; region: string; postalCode: string; country: string };
  onboarding: {
    applicationId: string;
    approvedAt: string;
    approvedBy: string;
    documents: { kind: string; documentDate: string | null }[];
  };
}

export async function buildCrmPayload(tx: Tx, applicationId: string): Promise<CrmClientPayload> {
  const [app] = await tx.select().from(applications).where(eq(applications.id, applicationId));
  if (!app?.approvedAt || !app.approvedBy) throw new Error('Application is not approved');
  const [approver] = await tx.select({ name: users.name }).from(users).where(eq(users.id, app.approvedBy));
  const docs = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.applicationId, applicationId), eq(documents.uploadStatus, 'uploaded'), isNull(documents.supersededAt)));
  const dates = docs.length
    ? await tx
        .select()
        .from(extractedFields)
        .where(and(inArray(extractedFields.documentId, docs.map((d) => d.id)), eq(extractedFields.field, 'document_date')))
    : [];

  return {
    externalRef: app.id,
    fullName: app.legalName ?? '',
    email: app.email ?? '',
    phone: app.phone ?? '',
    dateOfBirth: app.dateOfBirth ?? '',
    address: {
      line1: app.addressLine1 ?? '',
      line2: app.addressLine2 || null,
      city: app.city ?? '',
      region: app.region ?? '',
      postalCode: app.postalCode ?? '',
      country: app.country ?? '',
    },
    onboarding: {
      applicationId: app.id,
      approvedAt: app.approvedAt.toISOString(),
      approvedBy: approver?.name ?? '',
      documents: docs.map((d) => {
        const f = dates.find((x) => x.documentId === d.id);
        return { kind: d.kind, documentDate: f?.reviewedValue ?? f?.extractedValue ?? null };
      }),
    },
  };
}

/**
 * Adds the approved application to the CRM outbox. Call in the approval transaction.
 * The application id is the idempotency key, so the CRM can never receive it twice.
 */
export async function queueCrmDelivery(tx: Tx, applicationId: string, actorUserId: string) {
  const payload = await buildCrmPayload(tx, applicationId);
  const [row] = await tx
    .insert(crmDeliveries)
    .values({ applicationId, idempotencyKey: `clientflow-application-${applicationId}`, payload: payload as unknown as Record<string, unknown> })
    .onConflictDoNothing({ target: crmDeliveries.applicationId })
    .returning({ id: crmDeliveries.id });
  if (row) {
    await recordEvent(tx, { applicationId, actorUserId, type: 'crm_delivery_queued', payload: { deliveryId: row.id } });
  }
}
