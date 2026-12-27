import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useForm, type FieldPath } from 'react-hook-form';
import {
  DOCUMENT_KIND_LABELS,
  DOCUMENT_KINDS,
  onboardingFormSchema,
  type ApplicationDTO,
  type DocumentKind,
  type OnboardingForm as FormValues,
  type OnboardingFormInput,
} from '@clientflow/shared';
import { FileUpload } from '../../components/FileUpload';
import { api, ApiError } from '../../lib/api';
import { usePageTitle } from '../../lib/usePageTitle';

const FIELDS: { name: keyof FormValues; label: string; type?: string; autoComplete?: string; optional?: boolean; hint?: string; wide?: boolean }[] = [
  { name: 'legalName', label: 'Full legal name', autoComplete: 'name', hint: 'As it appears on your identification document.', wide: true },
  { name: 'email', label: 'Email address', type: 'email', autoComplete: 'email' },
  { name: 'phone', label: 'Phone number', type: 'tel', autoComplete: 'tel' },
  { name: 'dateOfBirth', label: 'Date of birth', type: 'date', autoComplete: 'bday' },
  { name: 'addressLine1', label: 'Street address', autoComplete: 'address-line1', wide: true },
  { name: 'addressLine2', label: 'Apartment, suite, etc.', autoComplete: 'address-line2', optional: true, wide: true },
  { name: 'city', label: 'City', autoComplete: 'address-level2' },
  { name: 'region', label: 'State or region', autoComplete: 'address-level1' },
  { name: 'postalCode', label: 'Postal code', autoComplete: 'postal-code' },
  { name: 'country', label: 'Country', autoComplete: 'country-name' },
];

const DOC_HINTS: Record<DocumentKind, string> = {
  id_document: 'A passport, driver’s license or national ID card.',
  proof_of_address: 'A utility bill or bank statement from the last 90 days showing your residential address.',
};

export function OnboardingForm({ application }: { application: ApplicationDTO }) {
  const qc = useQueryClient();
  const summaryRef = useRef<HTMLDivElement>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [missingDocs, setMissingDocs] = useState<DocumentKind[]>([]);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  usePageTitle(application.status === 'awaiting_client' ? 'Update your application' : 'Open your account');

  const defaults = Object.fromEntries(FIELDS.map((f) => [f.name, application.form[f.name] ?? ''])) as FormValues;
  const { register, handleSubmit, getValues, setError, watch, formState: { errors, isSubmitting } } = useForm<OnboardingFormInput, unknown, FormValues>({
    resolver: zodResolver(onboardingFormSchema),
    defaultValues: defaults,
    mode: 'onTouched',
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['my-applications'] });
  const docFor = (k: DocumentKind) => application.documents.find((d) => d.kind === k);
  const requested = application.infoRequest?.documentKinds ?? [];

  async function saveDraft() {
    setSaveState('saving');
    try {
      await api('PUT', `/applications/${application.id}`, getValues());
      setSaveState('saved');
    } catch {
      setSaveState('error');
    }
  }

  // Autosave a second after the client stops typing, so nothing is lost if they leave.
  const saveRef = useRef(saveDraft);
  saveRef.current = saveDraft;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = watch((_values, { type }) => {
      if (type !== 'change') return;
      setSaveState('idle');
      clearTimeout(timer);
      timer = setTimeout(() => saveRef.current(), 1000);
    });
    return () => {
      sub.unsubscribe();
      clearTimeout(timer);
    };
  }, [watch]);

  async function onValid(values: FormValues) {
    setFormError(null);
    setMissingDocs([]);
    const missing = DOCUMENT_KINDS.filter((k) => !docFor(k));
    if (missing.length) {
      setMissingDocs(missing);
      setFormError('Upload the required documents before submitting.');
      summaryRef.current?.focus();
      return;
    }
    try {
      await api('PUT', `/applications/${application.id}`, values);
      await api('POST', `/applications/${application.id}/submit`);
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.body.fieldErrors) {
        for (const [k, msg] of Object.entries(e.body.fieldErrors)) setError(k as FieldPath<FormValues>, { message: msg });
        setMissingDocs((e.body.missingDocuments as DocumentKind[]) ?? []);
      }
      setFormError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
      summaryRef.current?.focus();
    }
  }

  function onInvalid() {
    setFormError('Some fields need attention.');
    // Let the error summary render, then move focus to it for screen-reader and keyboard users.
    requestAnimationFrame(() => summaryRef.current?.focus());
  }

  const errorList = FIELDS.filter((f) => errors[f.name]);

  return (
    <div className="container">
      <h1>{application.status === 'awaiting_client' ? 'Update your application' : 'Open your account'}</h1>
      <p className="lead">We need a few details and two supporting documents. Your progress is saved automatically, so you can come back later.</p>

      {application.infoRequest && (
        <div className="alert alert-info" role="status">
          <strong>Our team needs more information.</strong>
          <p>{application.infoRequest.message}</p>
          {requested.length > 0 && <p>Please upload a new: {requested.map((k) => DOCUMENT_KIND_LABELS[k]).join(', ')}.</p>}
        </div>
      )}

      <div ref={summaryRef} tabIndex={-1} className="error-summary-anchor">
        {formError && (
          <div className="alert alert-error" role="alert">
            <strong>{formError}</strong>
            {(errorList.length > 0 || missingDocs.length > 0) && (
              <ul>
                {errorList.map((f) => (
                  <li key={f.name}><a href={`#f-${f.name}`}>{f.label}: {errors[f.name]?.message}</a></li>
                ))}
                {missingDocs.map((k) => <li key={k}><a href={`#doc-${k}`}>{DOCUMENT_KIND_LABELS[k]} is required</a></li>)}
              </ul>
            )}
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit(onValid, onInvalid)} noValidate>
        <section className="card" aria-labelledby="details-h">
          <h2 id="details-h">Your details</h2>
          <div className="form-grid">
            {FIELDS.map((f) => {
              const err = errors[f.name]?.message;
              const describedBy = [f.hint && `f-${f.name}-hint`, err && `f-${f.name}-error`].filter(Boolean).join(' ') || undefined;
              return (
                <div key={f.name} className={`field ${f.wide ? 'field-wide' : ''}`}>
                  <label htmlFor={`f-${f.name}`}>
                    {f.label} {f.optional && <span className="muted">(optional)</span>}
                  </label>
                  {f.hint && <p id={`f-${f.name}-hint`} className="hint">{f.hint}</p>}
                  <input
                    id={`f-${f.name}`}
                    type={f.type ?? 'text'}
                    autoComplete={f.autoComplete}
                    aria-invalid={Boolean(err)}
                    aria-describedby={describedBy}
                    aria-required={!f.optional}
                    {...register(f.name)}
                  />
                  {err && <p id={`f-${f.name}-error`} className="field-error">{err}</p>}
                </div>
              );
            })}
          </div>
        </section>

        <section className="card" aria-labelledby="docs-h">
          <h2 id="docs-h">Supporting documents</h2>
          <p className="hint">Files are stored privately and only used to verify your application.</p>
          <div className="upload-grid">
            {DOCUMENT_KINDS.map((k) => (
              <div key={k} id={`doc-${k}`}>
                <FileUpload
                  applicationId={application.id}
                  kind={k}
                  current={docFor(k)}
                  hint={DOC_HINTS[k]}
                  highlight={requested.includes(k)}
                  error={missingDocs.includes(k) ? `Upload your ${DOCUMENT_KIND_LABELS[k].toLowerCase()}.` : undefined}
                  onUploaded={() => {
                    setMissingDocs((m) => m.filter((x) => x !== k));
                    refresh();
                  }}
                />
              </div>
            ))}
          </div>
        </section>

        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={saveDraft} disabled={isSubmitting}>Save progress</button>
          <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
            {isSubmitting ? 'Submitting…' : application.status === 'awaiting_client' ? 'Resubmit application' : 'Submit application'}
          </button>
          <span aria-live="polite" className={saveState === 'error' ? 'field-error' : 'muted'}>
            {saveState === 'saving' && 'Saving…'}
            {saveState === 'saved' && 'All changes saved.'}
            {saveState === 'error' && 'Your progress could not be saved. Check your connection and try again.'}
          </span>
        </div>
      </form>
    </div>
  );
}
