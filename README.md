# ClientFlow

**AI-assisted client onboarding and document review.**

- **Clients** submit a form and two documents.
- **A background worker** extracts information from the documents (with Claude), and checks it against the form.
- **An operations specialist** reviews the flagged differences beside the original document, corrects mistakes and approves.
- **The approved record** is delivered to a (mock) CRM, safely retried and never duplicated.

AI only suggests values; a person approves. All people and documents in this repository are fictional.

▶ **[Watch the 1.5-minute walkthrough](docs/media/clientflow-walkthrough.webm)** · [Demo guide](docs/demo.md)

## What it does

| Client | Operations |
|---|---|
| Form with inline validation, keyboard access and autosave | Dashboard with status and CRM filters, counts and a 24-hour health panel |
| Direct-to-S3 uploads with progress and verification | Review workspace: document beside submitted and extracted values, with source quotes and pages |
| Status page that updates while documents process | Automatic checks: missing data, name/address mismatches, stale documents, low confidence |
| Clear requests when more information is needed | Corrections (originals kept), notes, information requests, approval with confirmation |
| | Retries for failed processing and failed CRM deliveries; full per-application history |

## Quick start

Requires Node 20+ (developed on Node 24) and Docker.

```bash
cp .env.example .env
docker compose up -d --wait          # Postgres 16 (:5433) + LocalStack S3/SQS (:4566)
npm install
npm run db:migrate
npm run samples                      # synthetic PDFs → samples/
npm run dev                          # API :4000 · worker · mock CRM :4500 · web :5173
npm run demo:seed -- --reset         # in a second terminal: builds every demo scenario (≈30 s)
```

Open http://localhost:5173 and sign in as `ops@clientflow.test` or any demo client (see [docs/demo.md](docs/demo.md)). The password for every account is `demo-password`.

To use **Claude** for extraction, add `ANTHROPIC_API_KEY=…` to `.env` and restart. Without a key, a deterministic stub extractor is used.

**Deploying for free:** Render + Neon + Backblaze B2, no credit card needed. It runs as one process, with a Postgres-backed queue in place of SQS. See [docs/deployment.md](docs/deployment.md).

## How it works

```
Browser ──▶ Fastify API ──▶ PostgreSQL ◀── Worker ──▶ Claude
   │            │                           ▲  │
   └─ presigned ▶ S3 (private) ◀────────────┘  └──▶ Mock CRM (Idempotency-Key)
                └──▶ SQS (DLQ) ─────────────▶ Worker
```

- **React + TypeScript** frontend; **Node + Fastify + TypeScript** API; **PostgreSQL** (Drizzle); **S3 + SQS** (LocalStack locally).
- **Asynchronous work.** The API responds immediately. Extraction and CRM delivery run in the background, with idempotent claims, retries and dead-lettering.
- **Separate statuses.** Business status, document processing and CRM delivery are tracked separately, so a technical failure never hides where an application stands.
- **Outbox delivery.** Approval and its CRM delivery are written in one transaction. Delivery uses idempotency keys, so retries never create duplicate clients.

Read more:
- [Architecture](docs/architecture.md): component, sequence and state diagrams, and the data model
- [Design decisions](docs/decisions.md): 15 decisions with their trade-offs
- [Reference](docs/reference.md): configuration, processing, checks, CRM delivery, security, API, tests
- [Performance](docs/performance.md): measured latency and throughput, with conditions
- [Usability and accessibility](docs/usability-review.md): audit findings, fixes, and the tester protocol
- [Demo](docs/demo.md): scenarios, talk track, video

## Testing

```bash
npm test             # 73 Vitest unit + integration tests (real Postgres, real mock CRM over HTTP)
npm run test:e2e     # Playwright: full stack in a browser, incl. axe WCAG 2.1 AA audit
npm run typecheck && npm run lint
npm run bench        # performance measurements → docs/perf-results.json
```

## Project status and limitations

All five planned phases are built. Known limitations:

- **Claude extraction is untested on real API calls.** No API key was available, so it's tested against a mocked SDK client only. Extraction accuracy and model latency are not yet measured.
- **No tester sessions have been run.** The [protocol](docs/usability-review.md#moderated-tester-protocol) is ready. The current findings come from an audit and walkthroughs, not from users.
- **Not live yet.** A free deployment (Render + Neon + Backblaze B2) is fully configured in [docs/deployment.md](docs/deployment.md) and was tested locally in production mode, but it hasn't been launched. A full AWS deployment (S3, SQS, separate services) isn't scripted.
- **US-centric matching.** Matching rules are tuned for US-style addresses and Western name order.
- **No ID expiry check**, because expiry isn't extracted.
- **No CRM updates after approval.** The CRM receives the record as it was at approval; later edits aren't synced.
- **Polling outbox.** CRM delivery polls about once a second, and metrics are computed from the events table. Both suit demo scale.
- **Local Docker setup.** Compose inlines its init scripts, because Colima can't bind-mount from external drives (kept in sync with `infra/`).
