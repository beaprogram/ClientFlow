# Reference

Configuration, behavior and API details. For the *why* behind these choices, see [decisions.md](decisions.md). For diagrams, see [architecture.md](architecture.md).

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL`, `TEST_DATABASE_URL` | Postgres on `localhost:5433` | App and test databases |
| `AWS_ENDPOINT_URL`, `S3_BUCKET`, `SQS_QUEUE_URL` | LocalStack | Remove `AWS_ENDPOINT_URL` to use real AWS, or point it at Backblaze B2 |
| `QUEUE_DRIVER` | `sqs` | `postgres` uses the `processing_jobs` table as the queue (free hosting, no AWS) |
| `PORT` | — | Set by hosts such as Render; overrides `API_PORT` |
| `MOCK_CRM_ADMIN_TOKEN` | — | Required header for the mock CRM's `/__admin` endpoints; set it on any public deployment |
| `SESSION_SECRET` | — | At least 32 characters |
| `WORKER_EXTRACTOR` | `auto` | `auto` = Claude if `ANTHROPIC_API_KEY` is set, otherwise the stub; or `claude` / `stub` |
| `ANTHROPIC_API_KEY` | — | Enables Claude extraction |
| `CLAUDE_EXTRACTION_MODEL` / `CLAUDE_EXTRACTION_EFFORT` | `claude-opus-5-5` / `medium` | Model and effort for extraction |
| `PROOF_OF_ADDRESS_MAX_AGE_DAYS` | `90` | Recency rule |
| `CRM_BASE_URL`, `CRM_API_KEY` | mock CRM on `:4500` | CRM endpoint |
| `CRM_TIMEOUT_MS`, `CRM_MAX_ATTEMPTS`, `CRM_RETRY_BASE_MS` | `5000`, `6`, `2000` | Delivery behavior |
| `MOCK_CRM_FAILURE_RATE`, `MOCK_CRM_TIMEOUT_RATE` | `0` | Random faults in the mock CRM (0–1) |

## Document processing

- **Uploads.**
  - The API issues a presigned PUT for a declared type (PDF, JPEG, PNG) and size (≤ 10 MB). After the upload it calls `HeadObject` to confirm the object exists and matches.
  - Documents are viewed through presigned GET URLs that last 5 minutes, issued only after an authorization check.
  - Replacing a document supersedes the old one; the old file is kept for history.
- **Queueing.** Submission commits one `processing_jobs` row per document, then sends one SQS message each. If a send fails, a sweeper in the API re-sends it within about 60 s.
- **Claiming.**
  - The worker claims a job with `UPDATE … WHERE status IN ('queued','failed') RETURNING`, so duplicate or concurrent messages are dropped.
  - A job left in `processing` by a crashed worker becomes reclaimable after 10 minutes.
  - On receipt the worker sets message visibility to 60 s and extends it every 30 s. The queue's own default is short (15 s), so a message delivered to a poller that died comes back quickly.
- **Retries.**
  - A transient error retries with backoff (5 s, 10 s…) up to 3 deliveries.
  - A permanent error fails immediately: a model refusal, or a 400/401/403 response.
  - On final failure the document is marked **Failed**, a blocking `processing_failed` issue is raised, and the file stays in S3. Ops can use **Retry processing**.
- **Results.** Fields are upserted on `(document_id, field)`, so reprocessing keeps reviewer corrections. When the last document finishes, the checks run and the application moves to **Needs review**. The application row is locked, so this happens exactly once.

### Extractors

**Claude** (`apps/worker/src/extractors/claude.ts`):
- The worker sends the PDF (as a `document` block) or the image to `client.beta.messages.parse` with a Zod schema per document type. Each field returns `{ value, source_page, source_text, confidence }`.
- The form is never sent to the model.
- Server-side refusal fallbacks are enabled (`fallbacks: "default"`).
- The response is validated again on our side, and confidence is clamped to [0, 1].

**Stub** (`apps/worker/src/extractors/stub.ts`) is deterministic. It echoes the form values and reacts to filename tags:

| Tag | Behavior |
|---|---|
| `_fail` | Always fails (retries, then **Failed**, then a blocking issue) |
| `_flaky` | Fails once, then succeeds on automatic retry |
| `_mismatch` | Returns a different address (the sample document really shows it) |
| `_stale` | Proof of address dated about 240 days ago |
| `_missing` | No name could be read |
| `_lowconf` | 42% confidence |
| `_slow` | Takes about 4 s, so progress states are visible |

## Review checks

These run when processing finishes and after every reviewer correction. The logic is in `packages/db/src/checks.ts`, and the matching rules in `packages/shared/src/matching.ts`.

| Code | Severity | When |
|---|---|---|
| `missing_document` | blocking | A required document is absent |
| `field_missing` | blocking | Name, address (proof of address) or document date is empty |
| `name_mismatch` | blocking / warning | Names differ / nearly match (missing middle name or initial, likely typo) |
| `address_mismatch` | blocking / warning | Addresses differ / nearly match (extra unit, typo) |
| `document_stale` | blocking | Proof of address older than `PROOF_OF_ADDRESS_MAX_AGE_DAYS` |
| `date_unreadable`, `date_in_future` | warning | Invalid or future date |
| `low_confidence` | warning | Unreviewed extraction below 60% confidence |
| `processing_failed` | blocking | Raised by the worker, not the checks; resolves when reprocessing succeeds |

- Matching ignores case, spacing, punctuation, accents and name order. It expands street abbreviations, maps US state names to their codes, and drops a trailing country.
- A correction that fixes a finding resolves its issue automatically.
- An issue a reviewer resolved is not reopened unless the compared values change.
- These checks help prioritize review. They do not establish document authenticity.

## CRM delivery

- **Outbox.** Approval writes a `crm_deliveries` row (a snapshot of the record plus `Idempotency-Key: clientflow-application-<id>`) in the approval transaction.
- **Claiming.** The worker claims due deliveries with `FOR UPDATE SKIP LOCKED` and a lease. Only the current lease holder may record a result.
- **Retries.**
  - 408, 425, 429, 5xx, timeouts and network errors go to **retrying**, with exponential backoff and ±20% jitter (2 s, 4 s, 8 s…, capped at 5 min), honoring `Retry-After`.
  - Other 4xx responses, or 6 failed attempts, go to **needs attention**. Ops can **Retry delivery**.
- **History.** Every attempt is a history event (outcome, status, duration, replayed?).

**Mock CRM** (`apps/mock-crm`) offers `POST /v1/clients`, which needs a bearer token and an `Idempotency-Key`:
- The same key with the same body replays the original response (200, `idempotent-replayed: true`).
- The same key with a different body is a 409.
- Faults can be queued while it runs:

```bash
npm run crm:fault -- error_503 error_503      # temporary failures, then automatic recovery
npm run crm:fault -- timeout_after_commit     # record saved, response lost; the retry replays it
npm run crm:fault -- reject_422               # permanent rejection → Needs attention → Retry delivery
npm run crm:fault -- rate_limit | error_500 | timeout | clear | stats
```

## Security

- **Sessions.** httpOnly, SameSite=Lax cookies. Tokens are stored as SHA-256 hashes. Passwords use argon2id.
- **Access.** Clients get **404** for other clients' applications and documents, so existence isn't revealed. Ops-only routes return 403 to clients.
- **Storage.** Documents live in a private bucket and are reached through short-lived presigned URLs. LocalStack doesn't enforce S3 auth, so on real AWS keep Block Public Access enabled.
- **Extraction.** The prompt treats document text as data, not instructions.

## API

| Method & path | Who | Purpose |
|---|---|---|
| `POST /api/auth/login`, `/logout`, `GET /me` | all | Session |
| `GET/POST /api/applications` | client | List own / start (or resume) a draft |
| `GET /api/applications/:id`, `PUT …` | owner/ops, owner | Read; save draft fields (autosave) |
| `POST /api/applications/:id/documents` | owner | Presigned upload URL |
| `POST /api/documents/:id/complete` | owner | Verify the S3 object, mark uploaded |
| `GET /api/documents/:id/url` | owner/ops | Short-lived view URL |
| `POST /api/applications/:id/submit` | owner | Submit / resubmit, enqueue processing |
| `GET /api/ops/applications?status=&crm=&q=&page=` | ops | Dashboard list |
| `GET /api/ops/applications/:id`, `…/events` | ops | Review detail, history |
| `PUT /api/review/documents/:docId/fields/:field` | ops | Correct or enter a field (re-runs checks) |
| `POST /api/review/issues/:id/resolve` | ops | Resolve an issue (optional note) |
| `POST /api/applications/:id/notes`, `/request-info`, `/approve` | ops | Review actions |
| `POST /api/documents/:id/reprocess` | ops | Retry a failed document |
| `POST /api/applications/:id/crm-delivery/retry` | ops | Re-send a delivery that needs attention |
| `GET /api/ops/metrics?hours=` | ops | Processing and delivery health |

## Tests

| Suite | Command | What it covers |
|---|---|---|
| Unit + integration (Vitest) | `npm test` | Schemas and matching rules; the full journey and the info-request loop; access isolation; upload verification; approval rules; duplicate and concurrent queue messages; retries, permanent failure and manual retry; sweeper; checks lifecycle; Claude extractor request shape and errors (mocked SDK); CRM delivery against a real mock CRM over HTTP (recovery, timeout after commit, rejection, exhaustion, concurrent workers, lease reclaim, metrics); mock CRM idempotency |
| End-to-end (Playwright) | `npm run test:e2e` | The real stack in a browser: submission → mismatch review → correction → approval → CRM delivery; autosave; keyboard tabs; access redirect on mobile; **axe WCAG 2.1 AA audit of 9 screen states** |
| Performance | `npm run bench` | See [performance.md](performance.md) |

E2E runs on ports 4100, 4600 and 5174 against `clientflow_test` and its own SQS queue, and always uses the stub extractor, so it never touches dev data or calls a paid API.
