import { useQuery } from '@tanstack/react-query';
import type { DocumentDTO } from '@clientflow/shared';
import { api } from '../lib/api';

/** Fetches a short-lived presigned URL (refreshed before it expires) and renders the document inline. */
/** `page` jumps a PDF to that page (supported by browser PDF viewers via the #page fragment). */
export function DocumentViewer({ doc, page }: { doc: DocumentDTO; page?: number | null }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['doc-url', doc.id],
    queryFn: () => api<{ url: string }>('GET', `/documents/${doc.id}/url`),
    staleTime: 4 * 60_000,
    refetchInterval: 4 * 60_000,
    refetchOnWindowFocus: false,
  });

  if (isLoading) return <div className="viewer viewer-empty">Loading document…</div>;
  if (isError || !data) return <div className="viewer viewer-empty">The document could not be loaded.</div>;

  return (
    <div className="viewer">
      {doc.mime === 'application/pdf' ? (
        <iframe key={page ?? 0} src={page ? `${data.url}#page=${page}` : data.url} title={`${doc.filename} (PDF)`} />
      ) : (
        <img src={data.url} alt={`Uploaded document ${doc.filename}`} />
      )}
      <a className="viewer-open" href={data.url} target="_blank" rel="noreferrer">Open in new tab ↗</a>
    </div>
  );
}
