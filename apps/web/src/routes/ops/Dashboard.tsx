import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUSES,
  CRM_DELIVERY_STATUS_LABELS,
  CRM_DELIVERY_STATUSES,
  type OpsListItemDTO,
} from '@clientflow/shared';
import { CrmBadge } from '../../components/CrmBadge';
import { OpsHealth, useOpsMetrics } from '../../components/OpsHealth';
import { StatusBadge } from '../../components/StatusBadge';
import { api, formatDate } from '../../lib/api';
import { usePageTitle } from '../../lib/usePageTitle';

const FILTERS = APPLICATION_STATUSES.filter((s) => s !== 'draft');

export function Dashboard() {
  usePageTitle('Applications');
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const crm = params.get('crm') ?? '';
  const q = params.get('q') ?? '';
  const page = Number(params.get('page') ?? '1');
  const [search, setSearch] = useState(q);
  const counts = useOpsMetrics().data?.applications;

  // Debounce search input into the URL.
  useEffect(() => {
    const t = setTimeout(() => {
      if (search !== q) update({ q: search, page: '' });
    }, 300);
    return () => clearTimeout(t);
  }, [search]); // only the input value drives the debounce

  function update(next: Record<string, string>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  }

  const qs = new URLSearchParams({ ...(status && { status }), ...(crm && { crm }), ...(q && { q }), page: String(page), pageSize: '25' });
  const { data, isLoading, isError, isFetching } = useQuery({
    queryKey: ['ops-list', status, crm, q, page],
    queryFn: () => api<{ items: OpsListItemDTO[]; total: number; page: number; pageSize: number }>('GET', `/ops/applications?${qs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="container wide">
      <div className="row-between">
        <h1>Applications</h1>
        <span className="muted" aria-live="polite">{isFetching ? 'Refreshing…' : data ? `${data.total} total` : ''}</span>
      </div>

      <OpsHealth />

      <div className="toolbar" role="search">
        <div className="field">
          <label htmlFor="search">Search</label>
          <input id="search" type="search" placeholder="Name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="status">Status</label>
          <select id="status" value={status} onChange={(e) => update({ status: e.target.value, page: '' })}>
            <option value="">All submitted</option>
            {FILTERS.map((s) => (
              <option key={s} value={s}>
                {APPLICATION_STATUS_LABELS[s]}{counts ? ` (${counts[s] ?? 0})` : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="crm">CRM delivery</label>
          <select id="crm" value={crm} onChange={(e) => update({ crm: e.target.value, page: '' })}>
            <option value="">Any</option>
            {CRM_DELIVERY_STATUSES.map((s) => <option key={s} value={s}>{CRM_DELIVERY_STATUS_LABELS[s]}</option>)}
          </select>
        </div>
      </div>

      {isError && <div className="alert alert-error" role="alert">Applications could not be loaded.</div>}
      {isLoading ? (
        <p className="page-loading">Loading applications…</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">Onboarding applications</caption>
            <thead>
              <tr><th scope="col">Client</th><th scope="col">Submitted</th><th scope="col">Status</th><th scope="col">Attention</th><th scope="col">CRM</th></tr>
            </thead>
            <tbody>
              {data?.items.length === 0 && (
                <tr><td colSpan={5} className="empty">No applications match these filters.</td></tr>
              )}
              {data?.items.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link to={`/ops/applications/${a.id}`} className="row-link">{a.clientName}</Link>
                    <div className="muted small">{a.email}</div>
                  </td>
                  <td>{formatDate(a.submittedAt)}</td>
                  <td><StatusBadge status={a.status} /></td>
                  <td>
                    {a.openIssues > 0 && <span className="badge badge-warn">{a.openIssues} open issue{a.openIssues > 1 ? 's' : ''}</span>}{' '}
                    {a.failedDocuments > 0 && <span className="badge badge-proc-failed">{a.failedDocuments} processing failed</span>}
                    {a.openIssues === 0 && a.failedDocuments === 0 && <span className="muted">—</span>}
                  </td>
                  <td>{a.crmStatus ? <CrmBadge status={a.crmStatus} /> : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <nav className="pager" aria-label="Pagination">
          <button className="btn btn-secondary" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button className="btn btn-secondary" disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>Next</button>
        </nav>
      )}
    </div>
  );
}
