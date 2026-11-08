import { useQuery } from '@tanstack/react-query';
import { DOCUMENT_KIND_LABELS, type ApplicationDTO } from '@clientflow/shared';
import { ProcessingBadge, StatusBadge } from '../../components/StatusBadge';
import { api, formatDate } from '../../lib/api';
import { usePageTitle } from '../../lib/usePageTitle';

const MESSAGES: Partial<Record<ApplicationDTO['status'], string>> = {
  submitted: 'We received your application.',
  processing: 'We received your application and are checking your documents. You can close this page; nothing else is needed from you right now.',
  needs_review: 'Your documents have been processed. A member of our team is reviewing your application.',
  approved: 'Your application has been approved. Welcome aboard!',
};

export function Status({ applicationId }: { applicationId: string }) {
  usePageTitle('Your application');
  const { data: app } = useQuery({
    queryKey: ['application', applicationId],
    queryFn: () => api<ApplicationDTO>('GET', `/applications/${applicationId}`),
    // Poll while the application or any document is still being processed. Keying on the
    // application status (not only documents) matters: a response read between the worker's
    // commits can show every document complete while the application still says "processing".
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return false;
      const busy = d.status === 'submitted' || d.status === 'processing' || d.documents.some((x) => x.processingStatus === 'pending' || x.processingStatus === 'processing');
      return busy ? 2000 : false;
    },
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
