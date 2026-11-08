# ClientFlow

AI-assisted client onboarding and document review. Clients submit a form and two documents. A background worker extracts information from the documents, and an operations specialist reviews, corrects and approves the application.

> **Status: Phases 1–4 complete.** The manual workflow, background processing (S3 + SQS via LocalStack), Claude-based extraction, automated review checks and reliable delivery to a mock CRM are implemented. Phase 5 (polish, testers, measured performance, demo) is next. All data and sample documents are fictional.

## Quick start

Requires Node 20+ (developed on Node 24) and Docker.

```bash
cp .env.example .env
docker compose up -d --wait     # Postgres 16 (port 5433) + LocalStack S3/SQS (port 4566)
npm install
npm run db:migrate && npm run db:seed
npm run samples                 # writes synthetic PDFs to samples/
npm run dev                     # API :4000, worker, mock CRM :4500, web :5173
```

Open http://localhost:5173. Every demo account uses the password `demo-password`:

| Account | Role |
|---|---|
| `maya@clientflow.test` | Client |
| `sam@clientflow.test` | Client (used to check isolation between clients) |
| `ops@clientflow.test` | Operations |

### Extraction: Claude or stub

The worker picks an extractor from `WORKER_EXTRACTOR`:

| Value | Behavior |
|---|---|
| `auto` (default) | Uses Claude when `ANTHROPIC_API_KEY` is set, otherwise the stub (and logs a warning) |
| `claude` | Always uses Claude (`CLAUDE_EXTRACTION_MODEL`, default `claude-opus-5-5`; `CLAUDE_EXTRACTION_EFFORT`, default `medium`) |
| `stub` | Deterministic test double that echoes form values and reacts to filename tags (below) |

To use Claude, add `ANTHROPIC_API_KEY=...` to `.env` and restart `npm run dev`. Unit, integration and E2E tests always use the stub or a mocked client and never call the API.

### Demo scenarios (via sample filenames)

With the **stub**, tags in the filename drive the behavior. With **Claude**, only the document content matters: `maya_poa_mismatch.pdf` really shows a different address, and `maya_poa_stale.pdf` really has an old statement date.

| Upload | Behavior |
|---|---|
| `maya_id.pdf` + `maya_poa.pdf` | Clean application that reaches **Needs review** |
| `maya_poa_mismatch.pdf` | The extracted address differs from the form, and the field is highlighted for the reviewer |
| `maya_id_flaky.pdf` | Fails once, then retries automatically and succeeds |
| `maya_id_fail.pdf` | Fails on all 3 deliveries. The document is marked **Failed** and a blocking issue is raised. Ops can choose **Retry processing**, enter the fields manually, or request a new document |
| `maya_poa_slow.pdf` | Takes about 4 seconds, so the Waiting, In progress and Complete states are visible |
| `maya_poa_stale.pdf` | Statement dated about 240 days ago, which raises a blocking **document_stale** issue (window: `PROOF_OF_ADDRESS_MAX_AGE_DAYS`, default 90) |
| `maya_id_missing.pdf` | Name can't be read, which raises a blocking **field_missing** issue that manual entry resolves |
| `maya_id_lowconf.pdf` | Low-confidence extraction, which raises a **warning** that doesn't block approval |

## Architecture

```
Browser ──/api (Vite proxy)──▶ Fastify API ──▶ PostgreSQL
   │                              │   ▲
   │ presigned PUT/GET            │   │ claim job, upsert fields, events
   ▼                              ▼   │
  S3 (private) ◀── GetObject ── Worker ◀── SQS doc-processing (DLQ after 3)
```

```
packages/shared   Zod schemas, statuses and DTO types (used by browser and server)
packages/db       Drizzle schema, migrations, seed, history writer; re-exports drizzle-orm as @clientflow/db/orm
apps/api          Fastify REST API: auth, applications, uploads, ops dashboard, review actions
apps/worker       SQS long-poll loop + processJob() + extractors
apps/worker       also runs the CRM outbox delivery loop (delivery.ts)
apps/mock-crm     Simulated external CRM: idempotent client creation, injectable faults
apps/web          React + Vite: client form/status, ops dashboard, review workspace
```

### CRM delivery (Phase 4)

```
approve ──(same transaction)──▶ crm_deliveries (outbox) ──▶ worker delivery loop ──HTTP──▶ mock CRM
                                   pending → in_progress → delivered
                                                         ↘ retrying (backoff) ↗
                                                         ↘ needs_attention ──(ops: Retry delivery)──▶ pending
```

- **Outbox.** Approval inserts the `crm_deliveries` row, with a snapshot of the approved record, in the approval transaction. Approval never depends on the CRM being up, and an approval can't exist without a tracked delivery.
- **Idempotency.** Every attempt sends `Idempotency-Key: clientflow-application-<id>`. The mock CRM stores keys and replays the original response, so a retry after the hardest case doesn't create a duplicate: the CRM committed the record but the response timed out.
- **Claiming.** Several workers can run at once. Deliveries are claimed with `FOR UPDATE SKIP LOCKED` and a lease (`locked_until`), and a worker whose lease expired can't record a result.
- **Retries.**
  - 408, 425, 429, 5xx, timeouts and network errors retry with exponential backoff and ±20% jitter: 2s, 4s, 8s… capped at 5 minutes, honoring `Retry-After`.
  - Other 4xx responses, or `CRM_MAX_ATTEMPTS` (6) failed attempts, set the delivery to **needs attention**.
  - Ops can **Retry delivery**, which resets the automatic retry count.
- **Visibility.**
  - Every attempt is a history event: outcome, HTTP status, duration, and whether the response was a replay.
  - The dashboard has a CRM column and filter.
  - The review workspace shows a delivery panel.
  - The worker writes structured logs: `deliveryId`, `applicationId`, `attempt`, `outcome`, `durationMs`.
- **Metrics.** `GET /api/ops/metrics?hours=24` (ops only) reports applications by status, processing p50/p95 and failed attempts, queue depth, CRM deliveries by status, attempts, replays, attempt latency and mean attempts per delivery. The dashboard's "Last 24 hours" panel shows them.

**Mock CRM** (`apps/mock-crm`) is a separate service with its own `mock_crm` schema, bearer-token auth and `POST /v1/clients`. Faults can be queued while it runs:

```bash
npm run crm:fault -- error_503 error_503      # two temporary failures, then automatic recovery
npm run crm:fault -- timeout_after_commit     # record saved, response lost; the retry replays it
npm run crm:fault -- reject_422               # permanent rejection → "Needs attention" → Retry delivery
npm run crm:fault -- stats                    # requests / created / replayed counts
```

`MOCK_CRM_FAILURE_RATE` and `MOCK_CRM_TIMEOUT_RATE` (0–1) add random faults for soak testing.

### Extraction and review checks (Phase 3)

**Claude extraction** (`apps/worker/src/extractors/claude.ts`):
- The worker sends the PDF (as a `document` block) or the image to `client.beta.messages.parse` with a per-document-type Zod schema (`betaZodOutputFormat`). Each field returns `{ value, source_page, source_text, confidence }`.
- The response is validated, values are trimmed, and confidence is clamped to [0, 1]. A missing value becomes a review issue, not an error.
- The submitted form values are **never** sent to the model, so extraction stays independent of what the client typed.
- The system prompt asks for verbatim quotes and honest uncertainty, and treats document text as data rather than instructions.
- Server-side refusal fallbacks are enabled (`fallbacks: "default"`).
- A refusal, or a 400/401/403 response, is a `PermanentExtractionError` and fails on the first try. Rate limits, 5xx errors and timeouts go back to the queue for retry. While a model call is running, the worker extends the SQS visibility timeout every 30 seconds.

**Checks** (`packages/db/src/checks.ts`, rules in `packages/shared/src/matching.ts`) run when processing finishes and again after every reviewer correction:

| Code | Severity | When |
|---|---|---|
| `missing_document` | blocking | A required document is absent |
| `field_missing` | blocking | A required field (name; address on proof of address; document date) has no value |
| `name_mismatch` | blocking / warning | Names differ / nearly match (missing middle name or initial, likely typo) |
| `address_mismatch` | blocking / warning | Addresses differ / nearly match (extra unit, typo, same house number and postal code) |
| `document_stale` | blocking | Proof of address is older than `PROOF_OF_ADDRESS_MAX_AGE_DAYS` |
| `date_unreadable`, `date_in_future` | warning | Date isn't a valid YYYY-MM-DD, or is in the future |
| `low_confidence` | warning | Unreviewed extraction below 60% confidence |

Matching ignores case, spacing, punctuation, accents and name order, expands common street abbreviations (St, Ave, Ter, Apt…), maps US state names to their codes, and drops a trailing country. Anything uncertain becomes a **warning** for the reviewer to decide.

Each issue stores the compared values and a fingerprint, which drives reconciliation:
- A correction that fixes a mismatch **resolves the issue automatically**.
- An issue a reviewer resolved (with a note) is **not reopened** unless the compared values change.
- Every reconciliation is recorded as a `checks_completed` history event.

These checks help prioritize review. They do not establish document authenticity.

In the review workspace:
- Issues are listed blocking first. **Show** jumps to the affected field.
- Each field shows its source quote, with **View page N** to open the PDF at that page.
- Resolving an issue asks for a note, which is recorded in history.

### Key design decisions

- **Uploads go directly to S3.** The API issues a presigned PUT for a declared type and size. After the upload, the API calls `HeadObject` to confirm the object exists and matches, then marks the document uploaded. Files never pass through the API. They are viewed through presigned GET URLs that expire after 5 minutes, issued only after an authorization check.
- **Business status is separate from technical status.** Application status (`submitted`, `processing`, `needs_review`, `awaiting_client`, `approved`) is tracked apart from per-document `processing_status` and per-attempt `processing_jobs`. A failed extraction doesn't hide the application. It still reaches `needs_review`, with a blocking issue that explains what failed.
- **Idempotent processing.** The worker claims a job with an atomic conditional `UPDATE … WHERE status IN ('queued','failed')`, so duplicate or concurrent deliveries are dropped. Extracted fields are unique on `(document_id, field)` and upserted, and reprocessing keeps reviewer corrections. A job left in `processing` by a crashed worker becomes reclaimable after 90 seconds.
- **Retries.** Failed attempts shorten the message's visibility timeout to give exponential backoff (5s, 10s, …). On the 3rd delivery the failure is recorded as final and acknowledged. The DLQ is a backstop for crashes and poison messages.
- **Consistency between the database and the queue.** The job row is committed before the SQS send. If the send fails, a sweeper in the API re-sends unsent jobs every 30 seconds.
- **Concurrency.** When two documents finish at the same time, the worker locks the application row (`SELECT … FOR UPDATE`), so exactly one of them moves the application to `needs_review`.
- **Append-only history.** Every state change writes an `events` row in the same transaction. Corrections record the extracted, previous and new values, and the original extracted value is never overwritten. Events are ordered by a `bigserial` sequence because events in one transaction share a timestamp.
- **Access control.** Session cookies are httpOnly and SameSite=Lax, with tokens stored as SHA-256 hashes. A client requesting another client's application or document gets **404**, which doesn't reveal that it exists. Ops-only routes return 403 to clients.
- **One active document per kind.** A partial unique index allows only one uploaded, non-superseded document of each kind per application. Replaced files are kept for history.

## API overview

| Method & path | Who | Purpose |
|---|---|---|
| `POST /api/auth/login`, `/logout`, `GET /me` | all | Session |
| `GET/POST /api/applications` | client | List own applications / start (or resume) a draft |
| `GET /api/applications/:id`, `PUT …` | owner/ops, owner | Read; save draft fields |
| `POST /api/applications/:id/documents` | owner | Presigned upload URL (type/size validated) |
| `POST /api/documents/:id/complete` | owner | Verify the S3 object and mark uploaded |
| `GET /api/documents/:id/url` | owner/ops | Short-lived view URL |
| `POST /api/applications/:id/submit` | owner | Submit or resubmit, then enqueue processing |
| `GET /api/ops/applications?status=&q=&page=` | ops | Dashboard list |
| `GET /api/ops/applications/:id`, `…/events` | ops | Review detail, history |
| `PUT /api/review/documents/:docId/fields/:field` | ops | Correct or enter a field (re-runs checks) |
| `POST /api/review/issues/:id/resolve` | ops | Resolve an issue (optional note) |
| `POST /api/applications/:id/notes`, `/request-info`, `/approve` | ops | Review actions |
| `POST /api/documents/:id/reprocess` | ops | Retry a failed document |
| `POST /api/applications/:id/crm-delivery/retry` | ops | Re-send a delivery that needs attention |
| `GET /api/ops/metrics?hours=` | ops | Processing and delivery health |

## Testing

```bash
npm test          # Vitest: 73 unit + integration tests against the real Postgres test DB
npm run test:e2e  # Playwright: full stack (API + worker + web) with LocalStack, isolated DB/queue/ports
npm run typecheck
```

Integration tests use in-memory S3 and SQS fakes and drive the real worker `processJob()`. They cover:
- the full journey and the info-request/resubmission loop
- cross-client access denial
- validation messages and upload verification
- approval blocking
- duplicate and concurrent message delivery
- automatic retry, permanent failure with the file preserved, and manual retry
- sweeper re-sends after a failed queue send
- the checks lifecycle: raised, blocks approval, auto-resolved by a correction, not reopened once accepted, configurable recency
- name and address matching rules
- Claude extractor request shape and error classification, using a mocked SDK client
- CRM delivery against a real mock CRM over HTTP:
  - success
  - 503/429/500 then recovery
  - timeout after commit (replayed, no duplicate)
  - 422 → needs attention → manual retry
  - retry exhaustion
  - concurrent workers (one attempt)
  - expired-lease reclaim, where the late result is discarded
  - backoff
  - metrics
- mock CRM idempotency: replay, conflicting reuse, 5 concurrent same-key requests → 1 record

E2E runs on ports 4100/5174 against `clientflow_test` and the `doc-processing-e2e` queue, so it never touches dev data.

## Known limitations

- **The Claude extractor has only been tested against a mocked client.** No API key was available during development, so extraction quality on real documents hasn't been measured yet. That belongs in Phase 5's measurements.
- Matching rules are heuristics tuned for US-style addresses and Western name order. Non-US address formats will produce more warnings.
- Only the proof of address has a recency rule. ID expiry isn't checked, because expiry isn't extracted.
- **LocalStack doesn't enforce S3 authentication**, so unsigned URLs also work locally. On real AWS, keep Block Public Access enabled on the bucket.
- **Colima / external drives.** Compose inlines the init scripts with `configs.content` (kept in sync with `infra/`), because bind mounts from outside the Docker VM's shared folders appear as empty directories.
- **Not deployed yet.** A deployment target is still to be chosen.
- **CRM delivery is outbox polling** (every second when idle). That's simple and transactional, but adds up to about a second of delivery latency. SQS or `LISTEN/NOTIFY` could replace polling at higher volume.
- The delivered record is the snapshot taken at approval. Later edits aren't synced, because there's no update flow to the CRM.
- Metrics come from SQL over the events table. That's fine at demo scale; a real deployment would export them to a metrics system.
- Phase 5 (tester sessions, accessibility audit, measured performance, demo video) is not started.
