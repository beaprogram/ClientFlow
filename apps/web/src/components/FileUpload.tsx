import { useId, useRef, useState } from 'react';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  DOCUMENT_KIND_LABELS,
  MAX_UPLOAD_BYTES,
  type DocumentDTO,
  type DocumentKind,
} from '@clientflow/shared';
import { api, ApiError, formatBytes, uploadWithProgress } from '../lib/api';

type State =
  | { phase: 'idle' }
  | { phase: 'uploading'; filename: string; progress: number }
  | { phase: 'error'; message: string };

interface Props {
  applicationId: string;
  kind: DocumentKind;
  current: DocumentDTO | undefined;
  hint: string;
  error?: string;
  highlight?: boolean;
  onUploaded: () => void;
}

/** Validates locally, uploads straight to S3 via a presigned URL, then confirms with the API. */
export function FileUpload({ applicationId, kind, current, hint, error, highlight, onUploaded }: Props) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ phase: 'idle' });

  async function handleFile(file: File) {
    if (!(ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(file.type)) {
      return setState({ phase: 'error', message: `"${file.name}" is not a supported type. Upload a PDF, JPEG or PNG.` });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return setState({ phase: 'error', message: `"${file.name}" is ${formatBytes(file.size)}. The limit is 10 MB.` });
    }
    if (file.size === 0) return setState({ phase: 'error', message: `"${file.name}" is empty.` });

    setState({ phase: 'uploading', filename: file.name, progress: 0 });
    try {
      const presign = await api<{ documentId: string; uploadUrl: string; headers: Record<string, string> }>(
        'POST',
        `/applications/${applicationId}/documents`,
        { kind, filename: file.name, mime: file.type, size: file.size },
      );
      await uploadWithProgress(presign.uploadUrl, file, presign.headers, (p) =>
        setState({ phase: 'uploading', filename: file.name, progress: p }),
      );
      await api('POST', `/documents/${presign.documentId}/complete`);
      setState({ phase: 'idle' });
      onUploaded();
    } catch (e) {
      const message =
        e instanceof ApiError
          ? (Object.values(e.body.fieldErrors ?? {})[0] ?? e.message)
          : e instanceof Error
            ? e.message
            : 'Upload failed.';
      setState({ phase: 'error', message });
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  const describedBy = [`${id}-hint`, `${id}-status`].join(' ');
  const shownError = state.phase === 'error' ? state.message : error;

  return (
    <div className={`upload ${shownError ? 'upload-invalid' : ''} ${highlight ? 'upload-highlight' : ''}`}>
      <div className="upload-head">
        <label htmlFor={id} className="upload-label">{DOCUMENT_KIND_LABELS[kind]}</label>
        {current && state.phase !== 'uploading' && <span className="badge badge-ok">Uploaded</span>}
      </div>
      <p id={`${id}-hint`} className="hint">{hint} PDF, JPEG or PNG, up to 10 MB.</p>

      <div id={`${id}-status`} aria-live="polite" className="upload-status">
        {state.phase === 'uploading' && (
          <div>
            <span>Uploading {state.filename}… {Math.round(state.progress * 100)}%</span>
            <progress max={1} value={state.progress} aria-label={`Upload progress for ${state.filename}`} />
          </div>
        )}
        {state.phase !== 'uploading' && current && (
          <span className="upload-file">✓ {current.filename} <span className="muted">({formatBytes(current.size)})</span></span>
        )}
        {shownError && <span className="field-error" role="alert">{shownError}</span>}
      </div>

      <input
        ref={inputRef}
        id={id}
        type="file"
        className="visually-hidden-file"
        accept={ALLOWED_UPLOAD_MIME_TYPES.join(',')}
        aria-describedby={describedBy}
        aria-invalid={Boolean(shownError)}
        tabIndex={-1} /* the visible button is the single keyboard stop */
        disabled={state.phase === 'uploading'}
        onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
      />
      <button
        type="button"
        className="btn btn-secondary"
        disabled={state.phase === 'uploading'}
        aria-label={`${current ? 'Replace' : 'Choose'} file for ${DOCUMENT_KIND_LABELS[kind]}`}
        aria-describedby={describedBy}
        onClick={() => inputRef.current?.click()}
      >
        {current ? 'Replace file' : 'Choose file'}
      </button>
    </div>
  );
}
