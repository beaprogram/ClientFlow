import { CRM_DELIVERY_STATUS_LABELS, type CrmDeliveryStatus } from '@clientflow/shared';

export function CrmBadge({ status }: { status: CrmDeliveryStatus }) {
  return (
    <span className={`badge badge-crm-${status}`}>
      {(status === 'in_progress' || status === 'retrying') && <span className="spinner" aria-hidden="true" />}
      {CRM_DELIVERY_STATUS_LABELS[status]}
    </span>
  );
}
