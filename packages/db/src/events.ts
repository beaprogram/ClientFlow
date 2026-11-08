import { events } from './schema.js';
import type { Tx } from './client.js';

/** Event types recorded in an application's history. */
export type EventType =
  | 'application_created'
  | 'application_updated'
  | 'document_uploaded'
  | 'document_replaced'
  | 'application_submitted'
  | 'processing_queued'
  | 'processing_started'
  | 'processing_completed'
  | 'processing_failed'
  | 'processing_retry_requested'
  | 'status_changed'
  | 'field_corrected'
  | 'note_added'
  | 'info_requested'
  | 'issue_resolved'
  | 'checks_completed'
  | 'crm_delivery_queued'
  | 'crm_delivery_attempt'
  | 'crm_delivered'
  | 'crm_delivery_failed'
  | 'crm_delivery_retry_requested'
  | 'application_approved';

/**
 * Appends an event to an application's history. Call with the same transaction
 * handle as the state change so history and state never disagree.
 */
export async function recordEvent(
  tx: Tx,
  e: { applicationId: string; actorUserId?: string | null; type: EventType; payload?: Record<string, unknown> },
): Promise<void> {
  await tx.insert(events).values({
    applicationId: e.applicationId,
    actorUserId: e.actorUserId ?? null,
    type: e.type,
    payload: e.payload ?? {},
  });
}
