import { useQuery } from '@tanstack/react-query';
import { DOCUMENT_KIND_LABELS, type ApplicationDTO } from '@clientflow/shared';
import { ProcessingBadge, StatusBadge } from '../../components/StatusBadge';
import { api, formatDate } from '../../lib/api';

const MESSAGES: Partial<Record<ApplicationDTO['status'], string>> = {
  submitted: 'We received your application.',
  processing: 'We received your application and are checking your documents. You can close this page; nothing else is needed from you right now.',
  needs_review: 'Your documents have been processed. A member of our team is reviewing your application.',
  approved: 'Your application has been approved. Welcome aboard!',
};

export function Status({ applicationId }: { applicationId: string }) {
  const { data: app } = useQuery({
    queryKey: ['application', applicationId],
    queryFn: () => api<ApplicationDTO>('GET', `/applications/${applicationId}`),
    // Poll while documents are being processed.
    refetchInterval: (q) =>
      q.state.data?.documents.some((d) => d.processingStatus === 'pending' || d.processingStatus === 'processing') ? 2000 : false,
  });
  if (!app) return <p className="page-loading">Loading…</p>;

  return (
    <div className="container narrow">
      <div className="card">
        <div className="row-between">
          <h1>Your application</h1>
          <StatusBadge status={app.status} />
        </div>
        <p className="lead" role="status">{MESSAGES[app.status]}</p>
        <dl className="kv">
          <dt>Submitted</dt><dd>{formatDate(app.submittedAt)}</dd>
          {app.approvedAt && (<><dt>Approved</dt><dd>{formatDate(app.approvedAt)}</dd></>)}
        </dl>
        <h2 className="h3">Documents</h2>
        <ul className="doc-list">
          {app.documents.map((d) => (
            <li key={d.id}>
              <span><strong>{DOCUMENT_KIND_LABELS[d.kind]}</strong><br /><span className="muted">{d.filename}</span></span>
              {/* Clients see "received" rather than technical failure details; ops handles retries. */}
              {d.processingStatus === 'failed' ? <span className="badge badge-proc-complete">Received</span> : <ProcessingBadge status={d.processingStatus} />}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
