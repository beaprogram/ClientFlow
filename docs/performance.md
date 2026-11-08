# Performance

These are measured results from one run of `npm run bench`. The raw output is in [`perf-results.json`](perf-results.json). Re-run the bench on your own machine before relying on these numbers.

## Test conditions

| | |
|---|---|
| Machine | MacBook Air (Mac16,12), Apple M4, 10 cores, 16 GB RAM, macOS (Darwin 27.2.0) |
| Runtime | Node v24.22.1; API, worker and mock CRM run with `tsx` (no build step), one process each |
| Infrastructure | Docker 29.6.1 on Colima (4 vCPU, 8 GB): PostgreSQL 16, LocalStack 3.8 (S3 + SQS) |
| Load generator | Same machine as the stack, closed loop (each client sends its next request as soon as one returns), 10 concurrent clients, 10 s per endpoint after a warm-up round |
| Data | 1,010 applications in the database (1,000 synthetic plus demo data); about 400 open review issues |
| Extraction | **Stub extractor** (no Anthropic API key was available). Pipeline timings **exclude model latency**. |
| Logging | API logs every request at `info` level, as in development |

Everything ran on one laptop, so the load generator, API, database and emulated AWS shared the same CPU. Treat these numbers as a baseline for comparing code changes. They don't predict production capacity.

## API latency

| Endpoint | Throughput | p50 | p95 | p99 | Errors |
|---|---:|---:|---:|---:|---:|
| `GET /api/health` (framework baseline) | 38,310 req/s | 0.2 ms | 0.3 ms | 0.9 ms | 0 |
| `GET /api/ops/applications` (dashboard page of 25) | 1,823 req/s | 5.3 ms | 7.2 ms | 8.8 ms | 0 |
| `GET /api/ops/applications?status=needs_review` | 1,833 req/s | 5.3 ms | 7.2 ms | 8.8 ms | 0 |
| `GET /api/ops/applications?q=…` (search) | 1,156 req/s | 8.5 ms | 11.3 ms | 13.5 ms | 0 |
| `GET /api/ops/applications/:id` (review detail) | 1,487 req/s | 6.5 ms | 8.6 ms | 10.4 ms | 0 |
| `PUT /api/applications/:id` (form autosave) | 840 req/s | 10.2 ms | 23.6 ms | 33.5 ms | 0 |
| `POST /api/applications/:id/documents` (presigned upload URL) | 2,061 req/s | 4.6 ms | 6.5 ms | 8.7 ms | 0 |
| `GET /api/ops/metrics` (24 h aggregates, 4 clients) | 542 req/s | 7.2 ms | 9.3 ms | 11.4 ms | 0 |
| `POST /api/auth/login` (argon2id, 4 clients) | 252 req/s | 15.7 ms | 17.4 ms | 19.5 ms | 0 |

Observations:
- **Every endpoint answered in under 35 ms at p99 under this load.** The interactive screens (dashboard, review detail) stay under 11 ms at p99.
- **Autosave is the slowest write.** Every save updates the application and appends a history event in one transaction, and all ten clients write the *same* row, so they contend for its lock. That is the worst case. Real clients each edit their own application.
- **Search is about 60% slower than the plain list.** `ILIKE '%term%'` can't use a B-tree index. A `pg_trgm` index would fix that once data grows.
- **Login is deliberately slow.** argon2id is a password hash designed to be expensive, and ~16 ms per login is acceptable.

## Pipeline: submission → review → CRM

30 applications (60 documents) were prepared with real presigned uploads to LocalStack S3, then submitted at the same moment:

| Measure | p50 | p95 | Max |
|---|---:|---:|---:|
| `POST /submit` request (validates, writes, enqueues 2 SQS messages) | 146 ms | 149 ms | 149 ms |
| Submitted → *Needs review* (queue + worker + checks) | 426 ms | 513 ms | 514 ms |
| Extraction step per document (stub) | 10 ms | 20 ms | 38 ms |
| Approved → *Delivered* to mock CRM (outbox + HTTP) | 321 ms | 336 ms | 336 ms |

- All 30 applications reached *Needs review* within **556 ms**, about **108 documents per second** with one worker process.
- All 30 approvals reached *Delivered* within **485 ms**.
- **0 duplicate CRM clients.**

Observations:
- **Submit takes about 146 ms because it is sequential:** two transactions, then two SQS sends to LocalStack, while 30 concurrent submissions compete. Batching the two sends (`SendMessageBatch`) is the obvious next step.
- **Delivery latency mostly comes from the outbox polling interval (1 s when idle).** The attempt itself is a few milliseconds. `LISTEN/NOTIFY`, or claiming right after commit, would bring this close to zero.
- **With Claude extraction, model time would dominate the pipeline.** Each document becomes one model call, typically seconds rather than milliseconds. The worker processes a batch of up to 5 messages concurrently, so expect throughput to be limited by model latency and rate limits. Measuring this is the first follow-up once an API key is available.

## Reproducing

```bash
npm run dev                         # or the non-watch "start" scripts for less noise
npm run bench                       # defaults: --apps=1000 --seconds=10 --concurrency=10 --pipeline=30
```

The bench creates synthetic `bench-*@clientflow.test` users and applications, then deletes them when it finishes.
