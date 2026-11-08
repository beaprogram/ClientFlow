# Design decisions

Short records of the decisions that shape ClientFlow: what was chosen, why, and what it costs.

### 1. AI suggests, a person decides
**Decision.** Extraction output is stored as `extracted_value` with a source page, a verbatim quote and a confidence. Reviewers write `reviewed_value`, and approval is always a human action.
**Why.** Financial onboarding needs accountability, and model output can be wrong.
**Trade-off.** Every application needs a review step, even a clean one. The checks make clean ones quick: zero issues means approve.

### 2. Extraction never sees the form
**Decision.** The Claude extractor receives only the document, never the values the client typed.
**Why.** If the model saw the form, it could "confirm" what the client wrote instead of reading the document, which would defeat the comparison checks.
**Trade-off.** Ambiguous fields can't be resolved using the form as context. Low confidence surfaces them instead.

### 3. Structured output with a schema per document type
**Decision.** Use `messages.parse` with a Zod schema per document type, rather than tool use or free text. Results are validated again on our side before saving.
**Why.** Schema-constrained output removes parsing failures. Opus 5.5 also doesn't allow forced tool choice.
**Trade-off.** The schema has to stay simple (no numeric range constraints), so confidence is clamped after parsing.

### 4. Uploads go directly to S3 via presigned URLs
**Decision.** The API issues a presigned PUT for a declared type and size. After the upload it calls `HeadObject` to confirm the object exists and matches.
**Why.** Large files never pass through the API process, and the bucket stays private.
**Trade-off.** It takes two extra round trips per file, plus the S3 bucket's CORS configuration.

### 5. Business status is separate from technical status
**Decision.** Application status, per-document processing status, per-attempt jobs and CRM delivery status are four separate fields.
**Why.** A failed extraction or CRM outage shouldn't hide the application's place in the workflow. Each failure gets its own retry path.
**Trade-off.** There are more states to explain. The architecture doc includes all four state machines.

### 6. Idempotent processing over exactly-once delivery
**Decision.** SQS is at-least-once. Workers claim jobs with a conditional `UPDATE`, and fields are upserted on `(document_id, field)`.
**Why.** Duplicate or concurrent deliveries are normal in queues. The claim makes them harmless.
**Trade-off.** A crashed worker's job waits for the stale-claim window (10 min) before another worker reclaims it. A short queue visibility timeout keeps message-level recovery fast.

### 7. Database row first, then the queue send, plus a sweeper
**Decision.** Commit the job row first, then send to SQS. A sweeper re-sends jobs whose send failed.
**Why.** This avoids the "message sent, transaction rolled back" class of bugs without needing distributed transactions.
**Trade-off.** If SQS is down at submit time, processing starts up to about 60 s late.

### 8. Transactional outbox for CRM delivery
**Decision.** Approval writes a `crm_deliveries` row in the same transaction. A worker loop delivers it.
**Why.** Approval never depends on the CRM being up, and an approval can't exist without a tracked delivery.
**Trade-off.** Polling adds up to about 1 s of latency (see [performance.md](performance.md)).

### 9. Idempotency key equals the application
**Decision.** Every attempt sends `Idempotency-Key: clientflow-application-<id>`. The mock CRM replays the original response for a repeated key.
**Why.** This handles the case where the CRM committed the record but the response was lost. Without it, a retry creates a duplicate client.
**Trade-off.** This relies on the CRM supporting idempotency keys. Real CRMs vary; the fallback is a lookup by `externalRef` before creating.

### 10. Leases plus SKIP LOCKED for deliveries
**Decision.** Claim with `FOR UPDATE SKIP LOCKED` and a `locked_until` lease. Only the current lease holder may record a result.
**Why.** Several workers can run at once without double-sending, and a dead worker's delivery is picked up after its lease expires.
**Trade-off.** A late result from an expired lease is discarded. This is safe because of the idempotency key, but costs a wasted attempt.

### 11. Checks are reconciled with issues, not just appended
**Decision.** Each finding stores the values it compared and a fingerprint. Re-running the checks resolves issues that no longer apply. Issues a reviewer accepted aren't reopened unless the values change.
**Why.** Reviewers shouldn't have to clear issues their own correction already fixed, or re-accept the same decision.
**Trade-off.** The reconciliation logic is more involved, and has its own tests.

### 12. Matching tolerates formatting and escalates uncertainty
**Decision.** Comparisons normalize case, accents, punctuation, name order, street abbreviations and US state names. Near matches become *warnings*; only clear differences block approval.
**Why.** The proposal asks for tolerance of basic formatting differences, with ambiguous cases shown to a person.
**Trade-off.** The rules are tuned to US-style addresses, so international formats produce more warnings.

### 13. Append-only history, written in the same transaction
**Decision.** Every state change writes an `events` row inside its own transaction. Corrections record the extracted, previous and new values.
**Why.** The history must never disagree with the state, and it serves both reviewers and developers.
**Trade-off.** It's a write per action, and the events table grows. Metrics are currently computed from it, which is fine at this scale.

### 14. Clients get 404 for other clients' records
**Decision.** Access checks return 404, not 403, for resources the client doesn't own.
**Why.** A 403 would reveal that the record exists.
**Trade-off.** It's slightly less explicit for debugging.

### 15. One monorepo with a shared schema package
**Decision.** Zod schemas in `packages/shared` validate both the browser form and the API. Drizzle lives in `packages/db`, shared by the API and worker, with a single copy of `drizzle-orm`.
**Why.** Client and server validation messages can't drift apart. The database model is defined once.
**Trade-off.** Workspace setup takes more care: hoisting, and one Vite and drizzle version across the repo.
