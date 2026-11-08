import {
  APPLICATION_STATUS_LABELS,
  PROCESSING_STATUS_LABELS,
  type ApplicationStatus,
  type ProcessingStatus,
} from '@clientflow/shared';

export function StatusBadge({ status }: { status: ApplicationStatus }) {
  return <span className={`badge badge-${status}`}>{APPLICATION_STATUS_LABELS[status]}</span>;
}

export function ProcessingBadge({ status }: { status: ProcessingStatus }) {
  return (
    <span className={`badge badge-proc-${status}`}>
      {status === 'processing' && <span className="spinner" aria-hidden="true" />}
      {PROCESSING_STATUS_LABELS[status]}
    </span>
  );
}
