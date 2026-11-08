import {
  APPLICATION_STATUS_LABELS,
  DOCUMENT_KIND_LABELS,
  EXTRACTED_FIELD_LABELS,
  type ApplicationStatus,
  type DocumentKind,
  type EventDTO,
  type ExtractedFieldName,
} from '@clientflow/shared';
import { formatDate } from '../lib/api';

type P = Record<string, unknown>;
const FORM_LABELS: Record<string, string> = {
  legalName: 'name', email: 'email', phone: 'phone', dateOfBirth: 'date of birth', addressLine1: 'street address',
  addressLine2: 'address line 2', city: 'city', region: 'region', postalCode: 'postal code', country: 'country',
};
const s = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : String(v));

function describe(e: EventDTO): { title: string; detail?: string } {
  const p = e.payload as P;
  switch (e.type) {
    case 'application_created': return { title: 'Application started' };
    case 'application_updated': return { title: 'Form updated', detail: (p.fields as string[] | undefined)?.map((f) => FORM_LABELS[f] ?? f).join(', ') };
    case 'document_uploaded': return { title: `Uploaded ${DOCUMENT_KIND_LABELS[p.kind as DocumentKind]}`, detail: s(p.filename) };
    case 'document_replaced': return { title: `Replaced ${DOCUMENT_KIND_LABELS[p.kind as DocumentKind]}`, detail: s(p.filename) };
    case 'application_submitted': return { title: p.resubmission ? 'Client resubmitted' : 'Application submitted' };
    case 'processing_queued': return { title: 'Document queued for processing', detail: `Attempt ${p.attempt}` };
    case 'processing_retry_requested': return { title: 'Processing retry requested', detail: `Attempt ${p.attempt}` };
    case 'processing_started': return { title: 'Processing started', detail: `Attempt ${p.attempt}, delivery ${p.delivery}` };
    case 'processing_completed': return { title: 'Processing complete', detail: `${(p.fields as unknown[]).length} fields extracted in ${p.durationMs} ms` };
    case 'processing_failed': return { title: p.final ? 'Processing failed' : 'Processing attempt failed (will retry)', detail: s(p.error) };
    case 'status_changed': return { title: `Status: ${APPLICATION_STATUS_LABELS[p.to as ApplicationStatus] ?? p.to}` };
    case 'field_corrected': return {
      title: `Corrected ${EXTRACTED_FIELD_LABELS[p.field as ExtractedFieldName]} (${DOCUMENT_KIND_LABELS[p.documentKind as DocumentKind]})`,
      detail: `${s(p.previousValue)} → ${s(p.newValue)}${p.extractedValue !== p.previousValue ? ` · originally extracted: ${s(p.extractedValue)}` : ''}`,
    };
    case 'note_added': return { title: 'Note', detail: s(p.body) };
    case 'info_requested': return { title: 'Information requested from client', detail: s(p.message) };
    case 'issue_resolved': return { title: 'Issue resolved', detail: [s(p.message), p.note ? `Note: ${p.note}` : ''].filter(Boolean).join(' · ') };
    case 'application_approved': return { title: 'Application approved' };
    case 'checks_completed': {
      const opened = (p.opened as { message: string }[] | undefined) ?? [];
      const resolved = (p.autoResolved as { message: string }[] | undefined) ?? [];
      return {
        title: `Checks: ${opened.length} issue${opened.length === 1 ? '' : 's'} raised${resolved.length ? `, ${resolved.length} resolved automatically` : ''}`,
        detail: [...opened.map((o) => `• ${o.message}`), ...resolved.map((r) => `✓ ${r.message}`)].join('\n'),
      };
    }
    default: return { title: e.type };
  }
}

export function Timeline({ events }: { events: EventDTO[] }) {
  if (!events.length) return <p className="muted">No history yet.</p>;
  return (
    <ol className="timeline">
      {[...events].reverse().map((e) => {
        const d = describe(e);
        return (
          <li key={e.id} className={`timeline-item timeline-${e.type}`}>
            <div className="timeline-title">{d.title}</div>
            {d.detail && <div className="timeline-detail">{d.detail}</div>}
            <div className="timeline-meta">
              {e.actor ? e.actor.name : 'System'} · <time dateTime={e.createdAt}>{formatDate(e.createdAt)}</time>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
