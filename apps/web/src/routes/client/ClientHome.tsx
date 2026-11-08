import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ApplicationDTO } from '@clientflow/shared';
import { api } from '../../lib/api';
import { OnboardingForm } from './OnboardingForm';
import { Status } from './Status';

/** Loads (or starts) the client's application and shows the form or the status view. */
export function ClientHome() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['my-applications'],
    queryFn: () => api<{ items: ApplicationDTO[] }>('GET', '/applications'),
  });
  const start = useMutation({
    mutationFn: () => api<ApplicationDTO>('POST', '/applications'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['my-applications'] }),
  });

  const current = list.data?.items[0];
  useEffect(() => {
    if (list.isSuccess && !current && !start.isPending && !start.isError) start.mutate();
  }, [list.isSuccess, current, start]);

  if (list.isError || start.isError) return <div className="container"><div className="alert alert-error" role="alert">We couldn't load your application. Please refresh the page.</div></div>;
  if (!current) return <p className="page-loading">Loading your application…</p>;

  return current.status === 'draft' || current.status === 'awaiting_client'
    ? <OnboardingForm application={current} />
    : <Status applicationId={current.id} />;
}
