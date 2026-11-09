import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  APPLICATION_STATUSES,
  DOCUMENT_KINDS,
  EXTRACTED_FIELD_NAMES,
  PROCESSING_STATUSES,
  type DocumentKind,
} from '@clientflow/shared';

export interface IssueDetails {
  fingerprint?: string;
  submitted?: string | null;
  extracted?: string | null;
  result?: string;
}

export const roleEnum = pgEnum('role', ['client', 'ops']);
export const applicationStatusEnum = pgEnum('application_status', APPLICATION_STATUSES);
export const documentKindEnum = pgEnum('document_kind', DOCUMENT_KINDS);
export const uploadStatusEnum = pgEnum('upload_status', ['pending', 'uploaded']);
export const processingStatusEnum = pgEnum('processing_status', PROCESSING_STATUSES);
/** `dead` = retries exhausted; the document is marked failed and awaits a manual retry. */
export const jobStatusEnum = pgEnum('job_status', ['queued', 'processing', 'complete', 'failed', 'dead']);
export const fieldNameEnum = pgEnum('field_name', EXTRACTED_FIELD_NAMES);
export const issueSeverityEnum = pgEnum('issue_severity', ['blocking', 'warning']);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull(),
  name: text('name').notNull(),
  ...timestamps,
});

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(), // random 32-byte token, hashed
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientUserId: uuid('client_user_id').notNull().references(() => users.id),
    status: applicationStatusEnum('status').notNull().default('draft'),
    legalName: text('legal_name'),
    email: text('email'),
    phone: text('phone'),
    dateOfBirth: text('date_of_birth'),
    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    city: text('city'),
    region: text('region'),
    postalCode: text('postal_code'),
    country: text('country'),
    infoRequest: jsonb('info_request').$type<{ message: string; documentKinds: DocumentKind[] }>(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('applications_status_idx').on(t.status), index('applications_client_idx').on(t.clientUserId)],
);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id').notNull().references(() => applications.id, { onDelete: 'cascade' }),
    kind: documentKindEnum('kind').notNull(),
    s3Key: text('s3_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    uploadStatus: uploadStatusEnum('upload_status').notNull().default('pending'),
    processingStatus: processingStatusEnum('processing_status').notNull().default('pending'),
    processingError: text('processing_error'),
    /** Set when the client uploads a replacement of the same kind. Superseded docs stay for history. */
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('documents_application_idx').on(t.applicationId),
    // At most one current (uploaded, non-superseded) document per kind per application.
    // Pending uploads don't count, so a replacement can be in flight while the old file stays current.
    uniqueIndex('documents_current_kind_uq')
      .on(t.applicationId, t.kind)
      .where(sql`superseded_at IS NULL AND upload_status = 'uploaded'`),
  ],
);

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    status: jobStatusEnum('status').notNull().default('queued'),
    enqueuedAt: timestamp('enqueued_at', { withTimezone: true }),
    /** Postgres queue driver only: deliveries so far, and when the job may next be received. */
    receiveCount: integer('receive_count').notNull().default(0),
    visibleAt: timestamp('visible_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    error: text('error'),
    ...timestamps,
  },
  (t) => [uniqueIndex('processing_jobs_doc_attempt_uq').on(t.documentId, t.attempt), index('processing_jobs_status_idx').on(t.status)],
);

export const extractedFields = pgTable(
  'extracted_fields',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
    field: fieldNameEnum('field').notNull(),
    extractedValue: text('extracted_value'),
    reviewedValue: text('reviewed_value'),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    sourcePage: integer('source_page'),
    sourceText: text('source_text'),
    confidence: real('confidence'),
    ...timestamps,
  },
  (t) => [uniqueIndex('extracted_fields_doc_field_uq').on(t.documentId, t.field)],
);

export const reviewIssues = pgTable(
  'review_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id').notNull().references(() => applications.id, { onDelete: 'cascade' }),
    /** Set when the issue concerns one document (e.g. processing failed). */
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'cascade' }),
    /** Set when the issue concerns one extracted field. */
    field: fieldNameEnum('field'),
    code: text('code').notNull(),
    severity: issueSeverityEnum('severity').notNull(),
    message: text('message').notNull(),
    /** Values compared and a fingerprint so a re-run can tell whether anything changed. */
    details: jsonb('details').$type<IssueDetails>().notNull().default({}),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('review_issues_application_idx').on(t.applicationId)],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Insertion order. Several events in one transaction share a timestamp, so order by this. */
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    applicationId: uuid('application_id').notNull().references(() => applications.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    // clock_timestamp(), not now(): now() is fixed for the whole transaction.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index('events_application_idx').on(t.applicationId, t.seq)],
);

/**
 * Outbox of approved records to deliver to the CRM. Written in the approval
 * transaction, so an approval can never exist without a delivery to track.
 * `in_progress` rows carry a lease (locked_until) so a crashed worker's row is reclaimed.
 */
export const crmDeliveryStatusEnum = pgEnum('crm_delivery_status', [
  'pending',
  'in_progress',
  'retrying',
  'delivered',
  'needs_attention',
]);

export const crmDeliveries = pgTable(
  'crm_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id').notNull().unique().references(() => applications.id, { onDelete: 'cascade' }),
    status: crmDeliveryStatusEnum('status').notNull().default('pending'),
    /** Sent as the CRM Idempotency-Key on every attempt, so retries never create duplicates. */
    idempotencyKey: text('idempotency_key').notNull(),
    /** Snapshot of the approved record at approval time. */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    /** Attempts since the last manual retry; drives backoff and the automatic retry limit. */
    cycleAttempts: integer('cycle_attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastError: text('last_error'),
    lastStatusCode: integer('last_status_code'),
    crmClientId: text('crm_client_id'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('crm_deliveries_due_idx').on(t.status, t.nextAttemptAt)],
);
