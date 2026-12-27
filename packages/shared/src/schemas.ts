import { z } from 'zod';

// ---- Statuses -------------------------------------------------------------

/** Business status of an application. Technical failures are tracked separately on documents/jobs. */
export const APPLICATION_STATUSES = [
  'draft',
  'submitted',
  'processing',
  'needs_review',
  'awaiting_client',
  'approved',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  processing: 'Processing',
  needs_review: 'Needs review',
  awaiting_client: 'Awaiting client',
  approved: 'Approved',
};

export const DOCUMENT_KINDS = ['id_document', 'proof_of_address'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  id_document: 'Identification document',
  proof_of_address: 'Proof of address',
};

export const PROCESSING_STATUSES = ['pending', 'processing', 'complete', 'failed'] as const;
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];
export const PROCESSING_STATUS_LABELS: Record<ProcessingStatus, string> = {
  pending: 'Waiting',
  processing: 'In progress',
  complete: 'Complete',
  failed: 'Failed',
};

export const EXTRACTED_FIELD_NAMES = ['name', 'address', 'document_date'] as const;
export type ExtractedFieldName = (typeof EXTRACTED_FIELD_NAMES)[number];
export const EXTRACTED_FIELD_LABELS: Record<ExtractedFieldName, string> = {
  name: 'Name',
  address: 'Address',
  document_date: 'Document date',
};

export const CRM_DELIVERY_STATUSES = ['pending', 'in_progress', 'retrying', 'delivered', 'needs_attention'] as const;
export type CrmDeliveryStatus = (typeof CRM_DELIVERY_STATUSES)[number];
export const CRM_DELIVERY_STATUS_LABELS: Record<CrmDeliveryStatus, string> = {
  pending: 'Pending',
  in_progress: 'Sending',
  retrying: 'Retrying',
  delivered: 'Delivered',
  needs_attention: 'Needs attention',
};

// ---- Uploads --------------------------------------------------------------

export const ALLOWED_UPLOAD_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const uploadRequestSchema = z.object({
  kind: z.enum(DOCUMENT_KINDS),
  filename: z.string().trim().min(1).max(200),
  mime: z.enum(ALLOWED_UPLOAD_MIME_TYPES, {
    error: 'Unsupported file type. Upload a PDF, JPEG or PNG.',
  }),
  size: z
    .number()
    .int()
    .positive('The file is empty.')
    .max(MAX_UPLOAD_BYTES, 'The file is larger than 10 MB.'),
});
export type UploadRequest = z.infer<typeof uploadRequestSchema>;

// ---- Onboarding form ------------------------------------------------------

const required = (label: string) => z.string().trim().min(1, `Enter your ${label}.`);

export const onboardingFormSchema = z.object({
  legalName: required('full legal name').max(200),
  email: z.string().trim().min(1, 'Enter your email address.').email('Enter a valid email address, like name@example.com.'),
  phone: z
    .string()
    .trim()
    .min(1, 'Enter your phone number.')
    .regex(/^[+()\d\s-]{7,20}$/, 'Enter a valid phone number using digits, spaces, +, - or ().'),
  dateOfBirth: z
    .string()
    .min(1, 'Enter your date of birth.')
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date in the format YYYY-MM-DD.')
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime())) return false;
      const now = new Date();
      const age = (now.getTime() - d.getTime()) / (365.25 * 24 * 3600 * 1000);
      return age >= 18 && age < 120;
    }, 'You must be at least 18 years old.'),
  addressLine1: required('street address').max(200),
  addressLine2: z.string().trim().max(200).optional().default(''),
  city: required('city').max(100),
  region: required('state or region').max(100),
  postalCode: required('postal code').max(20),
  country: required('country').max(100),
});
export type OnboardingForm = z.infer<typeof onboardingFormSchema>;
/** What the form holds before validation fills in the defaults. */
export type OnboardingFormInput = z.input<typeof onboardingFormSchema>;
/**
 * Drafts may be partially filled, including blank fields. Strict validation
 * (onboardingFormSchema) runs on submit.
 */
export const onboardingDraftSchema = z
  .object(
    Object.fromEntries(
      Object.keys(onboardingFormSchema.shape).map((k) => [k, z.string().trim().max(200).optional()]),
    ) as Record<keyof OnboardingForm, z.ZodOptional<z.ZodString>>,
  )
  .strict();

// ---- Auth / review --------------------------------------------------------

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const fieldCorrectionSchema = z.object({
  reviewedValue: z.string().trim().max(500),
});

export const noteSchema = z.object({ body: z.string().trim().min(1, 'Write a note.').max(4000) });

export const requestInfoSchema = z.object({
  message: z.string().trim().min(1, 'Describe what the client needs to provide.').max(4000),
  documentKinds: z.array(z.enum(DOCUMENT_KINDS)).default([]),
});

export const opsListQuerySchema = z.object({
  status: z.enum(APPLICATION_STATUSES).optional(),
  crm: z.enum(CRM_DELIVERY_STATUSES).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Formats the structured address for display and comparison. */
export function formatAddress(a: {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
}): string {
  return [a.addressLine1, a.addressLine2, a.city, [a.region, a.postalCode].filter(Boolean).join(' '), a.country]
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join(', ');
}
