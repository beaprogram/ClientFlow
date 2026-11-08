import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  compareAddresses,
  compareNames,
  daysBetween,
  DOCUMENT_KIND_LABELS,
  DOCUMENT_KINDS,
  EXTRACTED_FIELD_LABELS,
  formatAddress,
  parseIsoDate,
  type DocumentKind,
  type ExtractedFieldName,
} from '@clientflow/shared';
import type { Tx } from './client.js';
import { recordEvent } from './events.js';
import { applications, documents, extractedFields, reviewIssues } from './schema.js';

/** Issue codes owned by the checks. Other codes (e.g. processing_failed) are left alone. */
export const CHECK_CODES = [
  'missing_document',
  'field_missing',
  'name_mismatch',
  'address_mismatch',
  'document_stale',
  'date_unreadable',
  'date_in_future',
  'low_confidence',
] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

export const REQUIRED_FIELDS: Record<DocumentKind, ExtractedFieldName[]> = {
  id_document: ['name', 'document_date'],
  proof_of_address: ['name', 'address', 'document_date'],
};

export interface CheckOptions {
  /** Maximum age of a proof-of-address document, in days. */
  proofOfAddressMaxAgeDays: number;
  /** Extractions below this confidence (and not yet reviewed) raise a warning. */
  lowConfidenceThreshold?: number;
  now?: Date;
  actorUserId?: string | null;
}

interface Finding {
  code: CheckCode;
  severity: 'blocking' | 'warning';
  message: string;
  documentId: string | null;
  field: ExtractedFieldName | null;
  submitted?: string | null;
  extracted?: string | null;
  result?: string;
}

const key = (f: { code: string; documentId: string | null; field: string | null }) => `${f.code}|${f.documentId ?? ''}|${f.field ?? ''}`;
const fingerprint = (f: Finding) => JSON.stringify([key(f), f.submitted ?? null, f.extracted ?? null, f.result ?? null]);
const q = (s: string) => `“${s}”`;

/**
 * Runs the review checks for an application and reconciles them with stored issues:
 *  - new findings open an issue,
 *  - open issues that no longer apply (e.g. after a correction) resolve automatically,
 *  - a finding a reviewer already resolved is not reopened unless the compared values change.
 * Call inside the transaction that changed the data.
 */
export async function runChecks(tx: Tx, applicationId: string, opts: CheckOptions) {
  const now = opts.now ?? new Date();
  const [app] = await tx.select().from(applications).where(eq(applications.id, applicationId));
  if (!app) return { opened: [], autoResolved: [] };

  const docs = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.applicationId, applicationId), eq(documents.uploadStatus, 'uploaded'), isNull(documents.supersededAt)));
  const fields = docs.length
    ? await tx.select().from(extractedFields).where(inArray(extractedFields.documentId, docs.map((d) => d.id)))
    : [];

  const findings: Finding[] = [];
  const submittedName = app.legalName ?? '';
  const submittedAddress = formatAddress(app);

  for (const kind of DOCUMENT_KINDS) {
    if (!docs.some((d) => d.kind === kind)) {
      findings.push({ code: 'missing_document', severity: 'blocking', message: `${DOCUMENT_KIND_LABELS[kind]} has not been provided.`, documentId: null, field: null });
    }
  }

  for (const doc of docs) {
    if (doc.processingStatus !== 'complete') continue; // failures carry their own issue
    const label = DOCUMENT_KIND_LABELS[doc.kind];
    const lower = label.toLowerCase();
    for (const field of REQUIRED_FIELDS[doc.kind]) {
      const row = fields.find((f) => f.documentId === doc.id && f.field === field);
      const value = (row?.reviewedValue ?? row?.extractedValue ?? '').trim();
      const base = { documentId: doc.id, field, extracted: value || null };

      if (!value) {
        findings.push({ ...base, code: 'field_missing', severity: 'blocking', message: `${EXTRACTED_FIELD_LABELS[field]} could not be found on the ${lower}. Enter it from the document or request a clearer copy.` });
        continue;
      }

      const lowThreshold = opts.lowConfidenceThreshold ?? 0.6;
      if (row && row.reviewedValue == null && row.confidence != null && row.confidence < lowThreshold) {
        findings.push({ ...base, code: 'low_confidence', severity: 'warning', result: String(row.confidence), message: `${EXTRACTED_FIELD_LABELS[field]} on the ${lower} was extracted with low confidence (${Math.round(row.confidence * 100)}%). Check it against the document.` });
      }

      if (field === 'name') {
        const result = compareNames(submittedName, value);
        if (result !== 'match') {
          findings.push({
            ...base, code: 'name_mismatch', submitted: submittedName, result,
            severity: result === 'mismatch' ? 'blocking' : 'warning',
            message: result === 'mismatch'
              ? `Name on the ${lower} (${q(value)}) does not match the submitted name (${q(submittedName)}).`
              : `Name on the ${lower} (${q(value)}) is similar to but not the same as the submitted name (${q(submittedName)}). Confirm it is the same person.`,
          });
        }
      }

      if (field === 'address') {
        const result = compareAddresses(submittedAddress, value);
        if (result !== 'match') {
          findings.push({
            ...base, code: 'address_mismatch', submitted: submittedAddress, result,
            severity: result === 'mismatch' ? 'blocking' : 'warning',
            message: result === 'mismatch'
              ? `Address on the ${lower} (${q(value)}) does not match the submitted address (${q(submittedAddress)}).`
              : `Address on the ${lower} (${q(value)}) differs slightly from the submitted address (${q(submittedAddress)}). Confirm they are the same.`,
          });
        }
      }

      if (field === 'document_date') {
        const date = parseIsoDate(value);
        if (!date) {
          findings.push({ ...base, code: 'date_unreadable', severity: 'warning', message: `Document date on the ${lower} (${q(value)}) is not a valid YYYY-MM-DD date. Correct it from the document.` });
        } else if (daysBetween(now, date) > 1) {
          findings.push({ ...base, code: 'date_in_future', severity: 'warning', message: `Document date on the ${lower} (${value}) is in the future.` });
        } else if (doc.kind === 'proof_of_address') {
          const age = daysBetween(date, now);
          if (age > opts.proofOfAddressMaxAgeDays) {
            findings.push({ ...base, code: 'document_stale', severity: 'blocking', result: `${opts.proofOfAddressMaxAgeDays}`, message: `Proof of address is dated ${value}, ${age} days ago. It must be from the last ${opts.proofOfAddressMaxAgeDays} days.` });
          }
        }
      }
    }
  }

  // ---- Reconcile with stored issues ----
  const existing = await tx
    .select()
    .from(reviewIssues)
    .where(and(eq(reviewIssues.applicationId, applicationId), inArray(reviewIssues.code, [...CHECK_CODES])));
  const wanted = new Map(findings.map((f) => [fingerprint(f), f]));

  const autoResolved: typeof existing = [];
  for (const issue of existing) {
    if (issue.resolvedAt) continue;
    if (!wanted.has(issue.details.fingerprint ?? '')) {
      await tx.update(reviewIssues).set({ resolvedAt: now, updatedAt: now }).where(eq(reviewIssues.id, issue.id));
      autoResolved.push(issue);
    }
  }

  const opened: Finding[] = [];
  for (const [fp, f] of wanted) {
    if (existing.some((i) => i.details.fingerprint === fp && (!i.resolvedAt || i.resolvedBy))) continue; // still open, or accepted by a reviewer
    await tx.insert(reviewIssues).values({
      applicationId,
      documentId: f.documentId,
      field: f.field,
      code: f.code,
      severity: f.severity,
      message: f.message,
      details: { fingerprint: fp, submitted: f.submitted ?? null, extracted: f.extracted ?? null, result: f.result },
    });
    opened.push(f);
  }

  if (opened.length || autoResolved.length) {
    await recordEvent(tx, {
      applicationId,
      actorUserId: opts.actorUserId ?? null,
      type: 'checks_completed',
      payload: {
        opened: opened.map((f) => ({ code: f.code, severity: f.severity, message: f.message })),
        autoResolved: autoResolved.map((i) => ({ code: i.code, message: i.message })),
      },
    });
  }
  return { opened, autoResolved };
}

/** Reads the recency setting from the environment (default 90 days). */
export function checkOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): CheckOptions {
  const days = Number(env.PROOF_OF_ADDRESS_MAX_AGE_DAYS ?? 90);
  return { proofOfAddressMaxAgeDays: Number.isFinite(days) && days > 0 ? days : 90 };
}
