import type {
  ApplicationStatus,
  CrmDeliveryStatus,
  DocumentKind,
  ExtractedFieldName,
  ProcessingStatus,
} from './schemas.js';

export type Role = 'client' | 'ops';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface DocumentDTO {
  id: string;
  kind: DocumentKind;
  filename: string;
  mime: string;
  size: number;
  uploadStatus: 'pending' | 'uploaded';
  processingStatus: ProcessingStatus;
  processingError: string | null;
  createdAt: string;
}

export interface ExtractedFieldDTO {
  id: string;
  documentId: string;
  field: ExtractedFieldName;
  extractedValue: string | null;
  reviewedValue: string | null;
  sourcePage: number | null;
  sourceText: string | null;
  confidence: number | null;
}

export interface ReviewIssueDTO {
  id: string;
  documentId: string | null;
  field: ExtractedFieldName | null;
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  details: { submitted?: string | null; extracted?: string | null; result?: string };
  resolvedAt: string | null;
  /** True when a reviewer resolved it; false when it resolved automatically (e.g. after a correction). */
  resolvedByReviewer: boolean;
}

export interface EventDTO {
  id: string;
  type: string;
  actor: { id: string; name: string } | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ApplicationDTO {
  id: string;
  status: ApplicationStatus;
  clientName: string;
  form: {
    legalName: string | null;
    email: string | null;
    phone: string | null;
    dateOfBirth: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    region: string | null;
    postalCode: string | null;
    country: string | null;
  };
  infoRequest: { message: string; documentKinds: DocumentKind[] } | null;
  submittedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  documents: DocumentDTO[];
}

export interface CrmDeliveryDTO {
  status: CrmDeliveryStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  lastStatusCode: number | null;
  crmClientId: string | null;
  deliveredAt: string | null;
}

export interface ApplicationDetailDTO extends ApplicationDTO {
  extractedFields: ExtractedFieldDTO[];
  issues: ReviewIssueDTO[];
  crmDelivery: CrmDeliveryDTO | null;
}

export interface OpsMetricsDTO {
  windowHours: number;
  applications: Record<string, number>;
  processing: { completed: number; failedAttempts: number; p50Ms: number | null; p95Ms: number | null; queuedJobs: number };
  crm: {
    byStatus: Record<string, number>;
    attempts: number;
    successfulAttempts: number;
    replayedResponses: number;
    p50Ms: number | null;
    p95Ms: number | null;
    meanAttemptsToDeliver: number | null;
  };
}

export interface OpsListItemDTO {
  id: string;
  clientName: string;
  email: string | null;
  status: ApplicationStatus;
  submittedAt: string | null;
  openIssues: number;
  failedDocuments: number;
  crmStatus: CrmDeliveryStatus | null;
}
