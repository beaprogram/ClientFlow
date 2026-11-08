import { useQuery } from '@tanstack/react-query';
import type { OpsMetricsDTO } from '@clientflow/shared';
import { api } from '../lib/api';

const fmtMs = (ms: number | null) => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Small operational summary: processing latency and CRM delivery health over 24 h. */
export function useOpsMetrics() {
  return useQuery({
    queryKey: ['ops-metrics'],
    queryFn: () => api<OpsMetricsDTO>('GET', '/ops/metrics?hours=24'),
    refetchInterval: 10_000,
  });
}

export function OpsHealth() {
  const { data } = useOpsMetrics();
  if (!data) return null;
  const c = data.crm.byStatus;
  const stats: [string, string, string?][] = [
    ['Documents processed', String(data.processing.completed), `${data.processing.failedAttempts} failed attempts`],
    ['Processing time', `${fmtMs(data.processing.p50Ms)} median`, `p95 ${fmtMs(data.processing.p95Ms)}`],
    ['Waiting in queue', String(data.processing.queuedJobs)],
    ['CRM delivered', String(c.delivered ?? 0), `${(c.pending ?? 0) + (c.in_progress ?? 0) + (c.retrying ?? 0)} in flight`],
    ['CRM needs attention', String(c.needs_attention ?? 0)],
    ['CRM attempts', String(data.crm.attempts), `${data.crm.meanAttemptsToDeliver ?? '—'} per delivery · p95 ${fmtMs(data.crm.p95Ms)}`],
  ];
  return (
    <section className="health" aria-labelledby="health-h">
      <h2 id="health-h" className="h3">Last 24 hours</h2>
      <dl className="health-grid">
        {stats.map(([label, value, sub]) => (
          <div key={label} className={`health-stat ${label === 'CRM needs attention' && value !== '0' ? 'health-alert' : ''}`}>
            <dt>{label}</dt>
            <dd>
              <span className="health-value">{value}</span>
              {sub && <span className="muted small">{sub}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
