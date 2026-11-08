import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  DOCUMENT_KIND_LABELS,
  DOCUMENT_KINDS,
  EXTRACTED_FIELD_LABELS,
  formatAddress,
  type ApplicationDetailDTO,
  type DocumentDTO,
  type DocumentKind,
  type EventDTO,
  type ExtractedFieldDTO,
  type ExtractedFieldName,
  type CrmDeliveryDTO,
  type ReviewIssueDTO,
} from '@clientflow/shared';
import { CrmBadge } from '../../components/CrmBadge';
import { DocumentViewer } from '../../components/DocumentViewer';
import { ProcessingBadge, StatusBadge } from '../../components/StatusBadge';
import { Timeline } from '../../components/Timeline';
import { api, ApiError, formatDate } from '../../lib/api';
import { prefersReducedMotion, usePageTitle } from '../../lib/usePageTitle';

const FIELDS_BY_KIND: Record<DocumentKind, ExtractedFieldName[]> = {
  id_document: ['name', 'document_date'],
  proof_of_address: ['name', 'address', 'document_date'],
};

const ISSUE_LABELS: Record<string, string> = {
  address_mismatch: 'Address mismatch',
  name_mismatch: 'Name mismatch',
  field_missing: 'Missing',
  document_stale: 'Too old',
  date_unreadable: 'Unreadable date',
  date_in_future: 'Future date',
  low_confidence: 'Low confidence',
  processing_failed: 'Processing failed',
  missing_document: 'Missing document',
};
const issueLabel = (i: ReviewIssueDTO) =>
  i.code.endsWith('_mismatch') && i.severity === 'warning' ? `Possible ${ISSUE_LABELS[i.code]!.toLowerCase()}` : (ISSUE_LABELS[i.code] ?? i.code);

export function ReviewWorkspace() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const [selectedKind, setSelectedKind] = useState<DocumentKind>('id_document');
  const [actionError, setActionError] = useState<string | null>(null);
  const [viewerPage, setViewerPage] = useState<number | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingApprove, setConfirmingApprove] = useState(false);
  const tabRefs = useRef<Partial<Record<DocumentKind, HTMLButtonElement | null>>>({});

  const detail = useQuery({
    queryKey: ['ops-app', id],
    queryFn: () => api<ApplicationDetailDTO>('GET', `/ops/applications/${id}`),
    refetchInterval: (q) => {
      const d = q.state.data;
      const delivering = d?.crmDelivery && ['pending', 'in_progress', 'retrying'].includes(d.crmDelivery.status);
      return d?.status === 'processing' || d?.status === 'submitted' || delivering ? 2000 : false;
    },
  });
  const events = useQuery({
    queryKey: ['ops-events', id],
    queryFn: () => api<{ items: EventDTO[] }>('GET', `/ops/applications/${id}/events`),
    refetchInterval:
      detail.data?.status === 'processing' || (detail.data?.crmDelivery && detail.data.crmDelivery.status !== 'delivered' && detail.data.crmDelivery.status !== 'needs_attention')
        ? 2000
        : false,
  });

  const invalidate = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['ops-app', id] }),
    qc.invalidateQueries({ queryKey: ['ops-events', id] }),
    qc.invalidateQueries({ queryKey: ['ops-list'] }),
  ]);

  const action = useMutation({
    mutationFn: ({ method, path, body }: { method: string; path: string; body?: unknown }) => api(method, path, body),
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: (_data, vars) => {
      const done: [RegExp, string][] = [
        [/\/approve$/, 'Application approved. It will be sent to the CRM in the background.'],
        [/\/request-info$/, 'Request sent. The client will see it on their application.'],
        [/\/notes$/, 'Note added.'],
        [/\/resolve$/, 'Issue resolved.'],
        [/\/reprocess$/, 'Processing restarted.'],
        [/\/crm-delivery\/retry$/, 'Delivery queued again.'],
        [/\/fields\//, 'Field saved. Checks re-ran.'],
      ];
      setNotice(done.find(([re]) => re.test(vars.path))?.[1] ?? null);
      return invalidate();
    },
    onError: (e) => setActionError(e instanceof ApiError ? e.message : 'The action failed. Please try again.'),
  });

  const app = detail.data;
  usePageTitle(app ? `Review: ${app.form.legalName ?? app.clientName}` : 'Review');
  if (detail.isError) return <div className="container"><div className="alert alert-error" role="alert">This application could not be loaded.</div><Link to="/ops">Back to applications</Link></div>;
  if (!app) return <p className="page-loading">Loading application…</p>;

  const reviewable = app.status === 'needs_review';
  // Blocking first, then warnings; each group in the order raised.
  const openIssues = app.issues.filter((i) => !i.resolvedAt).sort((a, b) => Number(b.severity === 'blocking') - Number(a.severity === 'blocking'));
  const blocking = openIssues.filter((i) => i.severity === 'blocking');
  const busyDocs = app.documents.some((d) => d.processingStatus === 'pending' || d.processingStatus === 'processing');
  const approveBlockedReason = !reviewable
    ? null
    : blocking.length
      ? `Resolve ${blocking.length} blocking issue${blocking.length > 1 ? 's' : ''} first.`
      : busyDocs
        ? 'Documents are still processing.'
        : null;
  const doc = app.documents.find((d) => d.kind === selectedKind);
  const resolvedIssues = app.issues.filter((i) => i.resolvedAt);

  function selectKind(k: DocumentKind) {
    setSelectedKind(k);
    setViewerPage(null);
  }

  function showIssue(i: ReviewIssueDTO) {
    const d = app!.documents.find((x) => x.id === i.documentId);
    if (!d) return;
    selectKind(d.kind);
    if (i.field) {
      const id = `row-${d.kind}-${i.field}`;
      setFocused(id);
      const page = app!.extractedFields.find((f) => f.documentId === d.id && f.field === i.field)?.sourcePage;
      if (page) setViewerPage(page);
      requestAnimationFrame(() => {
        const el = document.getElementById(id);
        el?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        el?.querySelector('input')?.focus({ preventScroll: true });
      });
    }
  }

  return (
    <div className="container wide">
      <p><Link to="/ops">← All applications</Link></p>
      <div className="review-header">
        <div>
          <h1>{app.form.legalName ?? app.clientName}</h1>
          <p className="muted">Submitted {formatDate(app.submittedAt)}{app.approvedAt && ` · Approved ${formatDate(app.approvedAt)}`}</p>
        </div>
        <div className="review-actions">
          <StatusBadge status={app.status} />
          {reviewable && <RequestInfo onSubmit={(body) => action.mutateAsync({ method: 'POST', path: `/applications/${id}/request-info`, body })} />}
          {reviewable && !confirmingApprove && (
            <button
              className="btn btn-primary"
              disabled={Boolean(approveBlockedReason) || action.isPending}
              aria-describedby={approveBlockedReason ? 'approve-reason' : undefined}
              onClick={() => setConfirmingApprove(true)}
            >
              Approve
            </button>
          )}
          {reviewable && confirmingApprove && (
            <div className="confirm" role="group" aria-labelledby="confirm-approve">
              <span id="confirm-approve">Approve and send to the CRM?</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmingApprove(false)}>Cancel</button>
              <button
                className="btn btn-primary btn-sm"
                autoFocus
                disabled={action.isPending}
                onClick={() => { setConfirmingApprove(false); action.mutate({ method: 'POST', path: `/applications/${id}/approve` }); }}
              >
                Confirm approval
              </button>
            </div>
          )}
        </div>
      </div>
      {approveBlockedReason && <p id="approve-reason" className="hint align-right">{approveBlockedReason}</p>}
      {actionError && <div className="alert alert-error" role="alert">{actionError}</div>}
      {/* Persistent live region so screen readers announce each new notice. */}
      <div role="status" aria-live="polite">{notice && <div className="alert alert-success">{notice}</div>}</div>
      {app.status === 'awaiting_client' && app.infoRequest && (
        <div className="alert alert-info" role="status"><strong>Waiting for the client.</strong> Requested: {app.infoRequest.message}</div>
      )}
      {app.status === 'processing' && <div className="alert alert-info" role="status">Documents are being processed. This page updates automatically.</div>}
      {app.crmDelivery && (
        <CrmPanel delivery={app.crmDelivery} onRetry={() => action.mutate({ method: 'POST', path: `/applications/${id}/crm-delivery/retry` })} busy={action.isPending} />
      )}

      {app.issues.length > 0 && (
        <section className="card issues" aria-labelledby="issues-h">
          <h2 id="issues-h" className="h3">Needs attention ({openIssues.length})</h2>
          {openIssues.length === 0 && <p className="muted">All issues are resolved.</p>}
          <ul>
            {openIssues.map((i) => (
              <IssueItem
                key={i.id}
                issue={i}
                canResolve={reviewable}
                onShow={i.documentId ? () => showIssue(i) : undefined}
                onResolve={(note) => action.mutateAsync({ method: 'POST', path: `/review/issues/${i.id}/resolve`, body: { note } })}
              />
            ))}
          </ul>
          {resolvedIssues.length > 0 && (
            <details className="issues-resolved">
              <summary>Resolved ({resolvedIssues.length})</summary>
              <ul>
                {resolvedIssues.map((i) => (
                  <li key={i.id}>
                    ✓ {i.message} <span className="muted">· {i.resolvedByReviewer ? 'resolved by a reviewer' : 'resolved automatically'} {formatDate(i.resolvedAt)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      <div className="review-grid">
        <section aria-labelledby="doc-h" className="review-doc">
          <h2 id="doc-h" className="visually-hidden">Documents</h2>
          <div role="tablist" aria-label="Documents" className="tabs">
            {DOCUMENT_KINDS.map((k) => {
              const d = app.documents.find((x) => x.kind === k);
              return (
                <button
                  key={k}
                  ref={(el) => { tabRefs.current[k] = el; }}
                  role="tab"
                  id={`tab-${k}`}
                  aria-selected={selectedKind === k}
                  aria-controls={`panel-${k}`}
                  tabIndex={selectedKind === k ? 0 : -1}
                  className="tab"
                  onClick={() => selectKind(k)}
                  onKeyDown={(e: KeyboardEvent) => {
                    const i = DOCUMENT_KINDS.indexOf(k);
                    const next = e.key === 'ArrowRight' ? DOCUMENT_KINDS[(i + 1) % DOCUMENT_KINDS.length]
                      : e.key === 'ArrowLeft' ? DOCUMENT_KINDS[(i - 1 + DOCUMENT_KINDS.length) % DOCUMENT_KINDS.length]
                      : e.key === 'Home' ? DOCUMENT_KINDS[0] : e.key === 'End' ? DOCUMENT_KINDS[DOCUMENT_KINDS.length - 1] : undefined;
                    if (!next) return;
                    e.preventDefault();
                    selectKind(next);
                    tabRefs.current[next]?.focus();
                  }}
                >
                  {DOCUMENT_KIND_LABELS[k]} {d && <ProcessingBadge status={d.processingStatus} />}
                </button>
              );
            })}
          </div>
          <div role="tabpanel" id={`panel-${selectedKind}`} aria-labelledby={`tab-${selectedKind}`} tabIndex={0}>
            {doc ? (
              <>
                <DocMeta doc={doc} canRetry={app.status !== 'approved'} onRetry={() => action.mutate({ method: 'POST', path: `/documents/${doc.id}/reprocess` })} />
                <DocumentViewer doc={doc} page={viewerPage} />
              </>
            ) : (
              <p className="muted">No document uploaded.</p>
            )}
          </div>
        </section>

        <section aria-labelledby="fields-h" className="review-fields">
          <div className="card">
            <h2 id="fields-h" className="h3">{DOCUMENT_KIND_LABELS[selectedKind]}: fields</h2>
            {doc ? (
              <div className="field-rows">
                {FIELDS_BY_KIND[selectedKind].map((f) => (
                  <FieldRow
                    key={`${doc.id}-${f}`}
                    id={`row-${selectedKind}-${f}`}
                    focused={focused === `row-${selectedKind}-${f}`}
                    field={f}
                    submitted={f === 'name' ? app.form.legalName : f === 'address' ? formatAddress(app.form) : null}
                    data={app.extractedFields.find((x) => x.documentId === doc.id && x.field === f)}
                    issues={openIssues.filter((i) => i.documentId === doc.id && i.field === f)}
                    isPdf={doc.mime === 'application/pdf'}
                    onShowPage={setViewerPage}
                    editable={reviewable}
                    onSave={(reviewedValue) => action.mutateAsync({ method: 'PUT', path: `/review/documents/${doc.id}/fields/${f}`, body: { reviewedValue } })}
                  />
                ))}
              </div>
            ) : <p className="muted">Nothing to review yet.</p>}
          </div>

          <div className="card">
            <h2 className="h3">Submitted details</h2>
            <dl className="kv">
              <dt>Email</dt><dd>{app.form.email}</dd>
              <dt>Phone</dt><dd>{app.form.phone}</dd>
              <dt>Date of birth</dt><dd>{app.form.dateOfBirth}</dd>
              <dt>Address</dt><dd>{formatAddress(app.form)}</dd>
            </dl>
          </div>

          <div className="card">
            <h2 className="h3">History</h2>
            <NoteForm onSubmit={(body) => action.mutateAsync({ method: 'POST', path: `/applications/${id}/notes`, body: { body } })} />
            <Timeline events={events.data?.items ?? []} />
          </div>
        </section>
      </div>
    </div>
  );
}

function CrmPanel({ delivery, onRetry, busy }: { delivery: CrmDeliveryDTO; onRetry: () => void; busy: boolean }) {
  const attention = delivery.status === 'needs_attention';
  return (
    <section className={`card crm-panel ${attention ? 'crm-panel-alert' : ''}`} aria-labelledby="crm-h">
      <div className="row-between">
        <h2 id="crm-h" className="h3">CRM delivery</h2>
        <CrmBadge status={delivery.status} />
      </div>
      <p className="muted small" role="status">
        {delivery.status === 'delivered' && <>Delivered {formatDate(delivery.deliveredAt)} as <code>{delivery.crmClientId}</code> after {delivery.attempts} attempt{delivery.attempts === 1 ? '' : 's'}.</>}
        {delivery.status === 'pending' && 'Queued for delivery. The approval is recorded; delivery happens in the background.'}
        {delivery.status === 'in_progress' && 'Sending to the CRM…'}
        {delivery.status === 'retrying' && <>Attempt {delivery.attempts} failed{delivery.lastError ? ` (${delivery.lastError})` : ''}. Retrying automatically {formatDate(delivery.nextAttemptAt)}.</>}
        {attention && <>Delivery stopped after {delivery.attempts} attempt{delivery.attempts === 1 ? '' : 's'}: {delivery.lastError}. The approval is unaffected. Retrying is safe: the CRM will not create a duplicate.</>}
      </p>
      {attention && <button className="btn btn-primary btn-sm" onClick={onRetry} disabled={busy}>Retry delivery</button>}
    </section>
  );
}

function DocMeta({ doc, canRetry, onRetry }: { doc: DocumentDTO; canRetry: boolean; onRetry: () => void }) {
  return (
    <div className="doc-meta">
      <span>{doc.filename}</span>
      <ProcessingBadge status={doc.processingStatus} />
      {doc.processingStatus === 'failed' && (
        <>
          <span className="field-error">{doc.processingError}</span>
          {canRetry && <button className="btn btn-secondary btn-sm" onClick={onRetry}>Retry processing</button>}
        </>
      )}
    </div>
  );
}

function FieldRow({ id, focused, field, submitted, data, issues, isPdf, onShowPage, editable, onSave }: {
  id: string;
  focused: boolean;
  field: ExtractedFieldName;
  submitted: string | null;
  data: ExtractedFieldDTO | undefined;
  issues: ReviewIssueDTO[];
  isPdf: boolean;
  onShowPage: (page: number) => void;
  editable: boolean;
  onSave: (value: string) => Promise<unknown>;
}) {
  const effective = data?.reviewedValue ?? data?.extractedValue ?? '';
  const [value, setValue] = useState(effective);
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(effective), [effective]);

  const severity = issues.some((i) => i.severity === 'blocking') ? 'blocking' : issues.length ? 'warning' : null;
  const inputId = `fv-${field}`;

  return (
    <div id={id} className={`field-row ${severity ? `field-row-${severity}` : ''} ${focused ? 'is-focused' : ''}`}>
      <div className="field-row-head">
        <strong>{EXTRACTED_FIELD_LABELS[field]}</strong>
        {issues.map((i) => (
          <span key={i.id} className={`badge ${i.severity === 'blocking' ? 'badge-blocking' : 'badge-warn'}`}>{issueLabel(i)}</span>
        ))}
        {data?.reviewedValue != null && <span className="badge badge-ok">Corrected</span>}
      </div>
      <dl className="kv kv-tight">
        {submitted !== null && (<><dt>Submitted</dt><dd>{submitted || '—'}</dd></>)}
        <dt>Extracted</dt>
        <dd>
          {data?.extractedValue ?? <span className="muted">Not extracted</span>}
          {data?.confidence != null && data.extractedValue != null && <span className="muted small"> · {Math.round(data.confidence * 100)}% confidence</span>}
        </dd>
        {data?.reviewedValue != null && (<><dt>Reviewed</dt><dd>{data.reviewedValue}</dd></>)}
        {data?.sourceText && (
          <>
            <dt>Source</dt>
            <dd>
              <q className="source">{data.sourceText}</q>
              {data.sourcePage && (isPdf
                ? <> · <button type="button" className="btn-link small" onClick={() => onShowPage(data.sourcePage!)}>View page {data.sourcePage}</button></>
                : <span className="muted small"> · page {data.sourcePage}</span>)}
            </dd>
          </>
        )}
      </dl>
      {editable && (
        <form
          className="field-row-edit"
          onSubmit={async (e: FormEvent) => {
            e.preventDefault();
            setSaving(true);
            try { await onSave(value); } finally { setSaving(false); }
          }}
        >
          <label htmlFor={inputId} className="visually-hidden">Reviewed {EXTRACTED_FIELD_LABELS[field]}</label>
          <input id={inputId} value={value} onChange={(e) => setValue(e.target.value)} />
          <button className="btn btn-secondary btn-sm" disabled={saving || value === effective}>{saving ? 'Saving…' : 'Save'}</button>
        </form>
      )}
    </div>
  );
}

function IssueItem({ issue, canResolve, onShow, onResolve }: {
  issue: ReviewIssueDTO;
  canResolve: boolean;
  onShow?: () => void;
  onResolve: (note: string | undefined) => Promise<unknown>;
}) {
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState('');
  const noteId = `resolve-note-${issue.id}`;
  return (
    <li className={`issue issue-${issue.severity}`}>
      <div className="issue-body">
        <span>
          <span className={`badge ${issue.severity === 'blocking' ? 'badge-blocking' : 'badge-warn'}`}>{issue.severity === 'blocking' ? 'Blocking' : 'Warning'}</span>{' '}
          {issue.message}
        </span>
        {resolving && (
          <form className="issue-resolve" onSubmit={async (e) => { e.preventDefault(); await onResolve(note.trim() || undefined); }}>
            <label htmlFor={noteId}>Why is this acceptable? <span className="muted">(recorded in history)</span></label>
            <textarea id={noteId} rows={2} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
            <div className="form-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setResolving(false)}>Cancel</button>
              <button className="btn btn-primary btn-sm">Resolve issue</button>
            </div>
          </form>
        )}
      </div>
      {!resolving && (
        <div className="issue-actions">
          {onShow && <button className="btn btn-secondary btn-sm" onClick={onShow}>Show</button>}
          {canResolve && <button className="btn btn-secondary btn-sm" onClick={() => setResolving(true)}>Mark resolved</button>}
        </div>
      )}
    </li>
  );
}

function NoteForm({ onSubmit }: { onSubmit: (body: string) => Promise<unknown> }) {
  const [body, setBody] = useState('');
  return (
    <form className="note-form" onSubmit={async (e) => { e.preventDefault(); if (!body.trim()) return; await onSubmit(body); setBody(''); }}>
      <label htmlFor="note">Add a note</label>
      <textarea id="note" rows={2} value={body} onChange={(e) => setBody(e.target.value)} />
      <button className="btn btn-secondary btn-sm" disabled={!body.trim()}>Add note</button>
    </form>
  );
}

function RequestInfo({ onSubmit }: { onSubmit: (body: { message: string; documentKinds: DocumentKind[] }) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [kinds, setKinds] = useState<DocumentKind[]>([]);
  if (!open) return <button className="btn btn-secondary" onClick={() => setOpen(true)}>Request information</button>;
  return (
    <form
      className="request-info card"
      onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
      onSubmit={async (e) => { e.preventDefault(); await onSubmit({ message, documentKinds: kinds }); setOpen(false); }}
    >
      <label htmlFor="ri-msg">What does the client need to provide?</label>
      <textarea id="ri-msg" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} required autoFocus />
      <fieldset>
        <legend>Request new documents</legend>
        {DOCUMENT_KINDS.map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds(e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))} />
            {DOCUMENT_KIND_LABELS[k]}
          </label>
        ))}
      </fieldset>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
        <button className="btn btn-primary" disabled={!message.trim()}>Send request</button>
      </div>
    </form>
  );
}
