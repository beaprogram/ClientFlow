# Architecture

## Components

```mermaid
flowchart LR
  subgraph Browser
    C[Client: onboarding form + status]
    O[Ops: dashboard + review workspace]
  end
  subgraph ClientFlow
    API[Fastify API<br/>auth, validation, review actions]
    W[Worker<br/>SQS consumer + CRM outbox loop]
  end
  PG[(PostgreSQL<br/>applications, documents, jobs,<br/>fields, issues, events, deliveries)]
  S3[(S3<br/>private documents)]
  SQS[[SQS doc-processing<br/>+ DLQ]]
  AI[Claude API<br/>structured extraction]
  CRM[Mock CRM<br/>idempotent /v1/clients]

  C -- JSON /api --> API
  O -- JSON /api --> API
  C -- presigned PUT --> S3
  O -- presigned GET --> S3
  API --> PG
  API -- HeadObject / presign --> S3
  API -- enqueue job --> SQS
  SQS --> W
  W -- GetObject --> S3
  W -- PDF / image --> AI
  W --> PG
  W -- POST + Idempotency-Key --> CRM
```

- **The API** answers quickly and does no heavy work in the request path. Uploads go straight from the browser to S3.
- **The worker** runs two loops:
  - the SQS consumer, for document extraction and checks
  - the CRM outbox poller, for delivery
- **The mock CRM** is a separate process with its own schema, reachable only over HTTP, like a real third-party API.

## End-to-end flow

```mermaid
sequenceDiagram
  autonumber
  actor Client
  actor Ops
  participant API
  participant S3
  participant SQS
  participant Worker
  participant CRM as Mock CRM

  Client->>API: POST /applications/:id/documents
  API-->>Client: presigned PUT URL
  Client->>S3: PUT file (progress shown)
  Client->>API: POST /documents/:id/complete
  API->>S3: HeadObject (size + type match?)
  Client->>API: POST /applications/:id/submit
  API->>API: tx: status → processing, job rows, events
  API->>SQS: one message per document
  API-->>Client: 200 (client can leave)
  SQS->>Worker: receive (extends visibility)
  Worker->>Worker: atomic claim (UPDATE … WHERE status IN …)
  Worker->>S3: GetObject
  Worker->>Worker: extract (Claude or stub) → validate → upsert fields
  Worker->>Worker: last document? run checks → status needs_review
  Ops->>API: correct field / resolve issue (checks re-run)
  Ops->>API: approve
  API->>API: tx: status approved + crm_deliveries row (outbox)
  Worker->>Worker: claim due delivery (SKIP LOCKED + lease)
  Worker->>CRM: POST /v1/clients (Idempotency-Key)
  CRM-->>Worker: 201 / replayed 200 / 5xx / timeout
  Worker->>Worker: delivered · retrying (backoff) · needs_attention
```

## State machines

Business status, document processing and CRM delivery are tracked **separately**, so a technical failure never hides where the application stands.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> draft
  draft --> submitted: client submits
  submitted --> processing: jobs queued
  processing --> needs_review: all documents finished (or failed) and checks ran
  needs_review --> processing: ops retries a failed document
  needs_review --> awaiting_client: ops requests information
  awaiting_client --> processing: client resubmits with new documents
  awaiting_client --> needs_review: client resubmits, nothing to process
  needs_review --> approved: no blocking issues
  approved --> [*]
```

```mermaid
stateDiagram-v2
  direction LR
  state "Document processing" as D {
    [*] --> pending
    pending --> processing: worker claims job
    processing --> complete
    processing --> processing: transient error, SQS redelivers (≤3)
    processing --> failed: permanent error or 3rd failure → blocking issue
    failed --> pending: ops "Retry processing"
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "CRM delivery" as C {
    [*] --> pending: written in the approval transaction
    pending --> in_progress: claimed (lease)
    in_progress --> delivered: 2xx (incl. idempotent replay)
    in_progress --> retrying: 408/425/429/5xx/timeout
    retrying --> in_progress: backoff elapsed
    in_progress --> needs_attention: other 4xx, or retries exhausted
    needs_attention --> pending: ops "Retry delivery"
    in_progress --> in_progress: lease expired, reclaimed
  }
```

## Data model

```mermaid
erDiagram
  users ||--o{ applications : "owns (client)"
  users ||--o{ sessions : has
  applications ||--o{ documents : has
  applications ||--o{ review_issues : has
  applications ||--o{ events : "history (append-only)"
  applications ||--o| crm_deliveries : "outbox (1 per approval)"
  documents ||--o{ processing_jobs : "attempts"
  documents ||--o{ extracted_fields : "unique (document, field)"
  documents ||--o{ review_issues : "optional"
```

Key constraints:
- `documents`: at most one *current* document per kind. This is a partial unique index over uploaded, non-superseded rows. Replaced files are kept for history.
- `processing_jobs`: unique `(document_id, attempt)`.
- `extracted_fields`: unique `(document_id, field)`. Repeated processing upserts, and reviewer corrections live in `reviewed_value`, so the extracted value is never overwritten.
- `crm_deliveries`: unique `application_id`, plus a stable idempotency key.
- `events`: ordered by a `bigserial`, because several events in one transaction share a timestamp.

## Repository layout

```
packages/shared   Zod schemas, statuses, DTO types, matching rules (browser + server)
packages/db       Drizzle schema + migrations, history writer, checks engine, CRM outbox
apps/api          Fastify REST API
apps/worker       SQS consumer, extractors (Claude, stub), CRM delivery loop
apps/mock-crm     Simulated external CRM
apps/web          React + Vite UI, Playwright E2E, accessibility audit, demo recorder
scripts/          samples, demo seed, benchmark, CRM fault injection
```
