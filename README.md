# ClientFlow

Client onboarding where AI reads the documents, flags what does not match, and a person approves before anything reaches the CRM.

[![CI](https://github.com/beaprogram/ClientFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/beaprogram/ClientFlow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/beaprogram/ClientFlow)](LICENSE)
[![Top language](https://img.shields.io/github/languages/top/beaprogram/ClientFlow)](https://github.com/beaprogram/ClientFlow)

## Live demo

Not deployed yet. A free-tier deployment (Render, Neon, Backblaze B2) is configured and tested locally in production mode; see [docs/deployment.md](docs/deployment.md).

**Demo video:** [1.5-minute walkthrough](docs/media/clientflow-walkthrough.webm) · [Demo guide](docs/demo.md)

![Review workspace: a blocking address mismatch above the identification document, with submitted and extracted values side by side](docs/images/review-workspace.png)

| Operations dashboard | Client onboarding form |
|---|---|
| ![Operations dashboard with 24-hour health panel and CRM delivery states](docs/images/ops-dashboard.png) | ![Client onboarding form with autosaved draft](docs/images/onboarding-form.png) |

## What it does

- **Clients** fill in an autosaving form and upload two documents straight to private S3 storage.
- **A background worker** extracts fields with Claude (or a deterministic stub without a key) and checks them against the form: missing data, name and address mismatches, stale documents, low confidence.
- **An operations specialist** reviews each flag beside the source page, corrects values (originals are kept) and approves. The approved record is delivered to a mock CRM with idempotency keys, so retries never create a duplicate client.

## Key results

| Result | Measured | Source |
|---|---|---|
| Automated tests | 88 Vitest unit and integration tests on PostgreSQL, 5 Playwright browser runs, all passing in CI | [CI workflow](.github/workflows/ci.yml) |
| Submission to review | 30 applications (60 documents) submitted at once all reached *Needs review* within 556 ms, about 108 documents/s on one worker | [perf-results.json](docs/perf-results.json) |
| CRM delivery | 30 approvals delivered within 485 ms, with 0 duplicate CRM clients | [perf-results.json](docs/perf-results.json) |
| API latency | Every measured endpoint at or under 33.5 ms p99 with 10 concurrent clients; review detail 10.4 ms p99 at 1,487 req/s | [perf-results.json](docs/perf-results.json) |
| Review rules | On 50 hand-labelled name and address pairs, no real difference was auto-accepted and no identical value was blocked; 4 of 9 real address differences were raised only as warnings | [eval/README.md](eval/README.md) |
| Extraction accuracy | Not measured yet. A labelled set of 32 synthetic documents and a scoring runner are ready; running it calls a paid API | [eval/README.md](eval/README.md) |
| Accessibility | Automated axe WCAG 2.1 AA audit passes on every main screen | [a11y.spec.ts](apps/web/e2e/a11y.spec.ts) |

Performance was measured on one laptop (Apple M4, 10 cores, 16 GB) with the load generator, API, PostgreSQL and LocalStack sharing its CPU, using the stub extractor, so model latency is excluded. Conditions and observations are in [docs/performance.md](docs/performance.md).

## Architecture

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

- **Asynchronous work.** The API responds immediately. Extraction and CRM delivery run in the background with idempotent claims, retries and a dead-letter queue.
- **Separate statuses.** Business status, document processing and CRM delivery are tracked separately, so a technical failure never hides where an application stands.
- **Outbox delivery.** Approval and its CRM delivery row are written in one transaction, and due times use the database clock.

Sequence and state diagrams and the data model are in [docs/architecture.md](docs/architecture.md); the trade-offs are in [docs/decisions.md](docs/decisions.md).

## Quick start

Requires Node 24 and Docker. Compose runs PostgreSQL 16 and LocalStack (S3, SQS); the app runs from npm.

```bash
cp .env.example .env
docker compose up -d --wait   # PostgreSQL :5433, LocalStack :4566
npm install
npm run db:migrate
npm run dev                   # API :4000, worker, mock CRM :4500, web :5173
npm run demo:seed -- --reset  # second terminal: builds every demo scenario
```

Open http://localhost:5173 and sign in as `ops@clientflow.test` or any demo client listed in [docs/demo.md](docs/demo.md). Every account uses the password `demo-password`. Without `ANTHROPIC_API_KEY` in `.env`, the deterministic stub extractor is used.

## Tests

```bash
npm test                      # Vitest: 78 unit and integration tests against PostgreSQL
npm run test:e2e              # Playwright: full stack in Chromium, plus the axe audit
npm run typecheck && npm run lint
npm run bench                 # performance run, writes docs/perf-results.json
```

Current verified count: **88 Vitest tests and 5 Playwright runs** (4 scenarios on desktop Chrome, one repeated on a Pixel 7 viewport), passing in [CI](.github/workflows/ci.yml) on every push. The tests use the stub extractor, so no model API is called.

## Tech stack

- **Frontend:** React, TypeScript, Vite
- **API and worker:** Node 24, Fastify, TypeScript
- **Data:** PostgreSQL 16 with Drizzle ORM
- **Storage and queue:** S3 and SQS (LocalStack locally)
- **Extraction:** Claude API with structured output, or a deterministic stub
- **Testing and CI:** Vitest, Playwright, axe-core, GitHub Actions

## Project structure

```
apps/
  api/          Fastify API: auth, applications, review actions, CRM retry
  worker/       SQS consumer, extraction, checks, CRM outbox delivery
  mock-crm/     Simulated CRM with idempotent client creation and injectable faults
  web/          React client and operations UI, Playwright tests
packages/
  db/           Drizzle schema, migrations, seed data
  shared/       Types and validation shared by API and web
scripts/        Demo seeding, sample PDFs, benchmark
samples/        Synthetic documents used by the demo and tests
docs/           Architecture, decisions, performance, deployment, demo
```

## Limitations

- **Claude extraction is untested on real API calls.** It is tested against a mocked SDK client only, so extraction accuracy and model latency are not measured.
- **No tester sessions have been run.** The [protocol](docs/usability-review.md#moderated-tester-protocol) is ready; current findings come from an audit and walkthroughs.
- **US-centric matching.** Matching rules are tuned for US-style addresses and Western name order.
- **No ID expiry check**, because expiry is not extracted.
- **No CRM updates after approval.** The CRM receives the record as it was at approval.
- **Polling outbox.** CRM delivery polls about once a second, and metrics are computed from the events table. Both suit demo scale.

## Documentation

- [Architecture](docs/architecture.md): component, sequence and state diagrams, data model
- [Design decisions](docs/decisions.md): 15 decisions with their trade-offs
- [Reference](docs/reference.md): configuration, processing, checks, CRM delivery, security, API
- [Performance](docs/performance.md): measured latency and throughput, with conditions
- [Usability and accessibility](docs/usability-review.md): audit findings, fixes, tester protocol
- [Deployment](docs/deployment.md): free-tier setup on Render, Neon and Backblaze B2

All people and documents in this repository are fictional. Licensed under [MIT](LICENSE).
