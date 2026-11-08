# Demo

**Video:** [`media/clientflow-walkthrough.webm`](media/clientflow-walkthrough.webm). It's a 1.5-minute captioned recording with no narration, made with Playwright against the real stack. Open it in Chrome, Firefox or VLC.

## Setting up

```bash
docker compose up -d --wait
npm run dev                          # terminal 1
npm run demo:seed -- --reset         # terminal 2: about 30 s; wipes and rebuilds dev data
```

`demo:seed` drives the real stack: logins, presigned S3 uploads, SQS, the worker, checks, approvals and the mock CRM. It builds these scenarios (password `demo-password` for all):

| Account | State | What it shows |
|---|---|---|
| `priya@clientflow.test` | Needs review, no issues | A clean application that's ready to approve |
| `maya@clientflow.test` | Needs review, blocking | Address on the proof of address doesn't match the form |
| `jordan@clientflow.test` | Needs review, blocking | ID couldn't be processed; the file is kept; retry or enter manually |
| `aisha@clientflow.test` | Needs review, blocking | Proof of address is about 8 months old |
| `lucas@clientflow.test` | Awaiting client | Reviewer asked for a clearer ID; log in as Lucas to see the request |
| `sam@clientflow.test` | Approved, delivered | Delivered to the CRM on the first attempt |
| `elena@clientflow.test` | Approved, delivered | CRM outage, then a lost response; recovered automatically with no duplicate |
| `tomas@clientflow.test` | Approved, needs attention | CRM rejected the record; **Retry delivery** |
| `noah@clientflow.test` | Draft | Partly completed form, for submitting live |
| `ops@clientflow.test` | Operations | The reviewer |

The demo assumes the **stub extractor** (no `ANTHROPIC_API_KEY`). The documents are consistent per person, so Claude extraction produces the same scenarios. To re-record the video, run `npm run demo:record`, which reseeds the data first.

## 5-minute talk track

1. **The problem (30 s).** Onboarding teams re-key data from documents, chase inconsistencies across email, and lose track of what has been checked.
2. **Client (60 s).** Sign in as Noah.
   - Submit with gaps: errors appear beside each field, with a linked summary.
   - Fill the form: it autosaves. Upload two documents: they go straight to private storage, with progress.
   - Submit. The status page updates while the worker processes the documents.
3. **Triage (30 s).** Sign in as ops.
   - The dashboard shows counts per status, the 24-hour health panel and CRM state.
   - Filter to *Needs review*.
4. **Review (90 s).** Open Maya.
   - The blocking issue explains the mismatch. **Show** jumps to the field: submitted value, extracted value, verbatim source quote, and **View page N** beside the PDF.
   - Correct it and say why. The checks re-run and resolve the issue. Approve, confirm, and watch the CRM panel reach *Delivered*.
   - The history shows who changed what, the values before and after, and each delivery attempt.
5. **Failure handling (60 s).**
   - Jordan: processing failed, the file is preserved, retry or enter manually.
   - Tomás: CRM rejection → **Retry delivery**. This is safe because of the idempotency key.
   - Elena's history: a 503, then a timeout after the CRM had already saved, then a replay. One client, no duplicate.
6. **Engineering (30 s).**
   - Outbox plus idempotency keys, `SKIP LOCKED` leases, separate business and technical status.
   - 78 automated tests (73 Vitest, 5 Playwright including a 9-screen axe audit); performance figures are measured, not estimated.
   - AI only suggests; a person approves.

## Questions to expect

- **"What if Claude is wrong?"** Every value carries its source quote and page, the reviewer corrects it, and the history keeps both versions. Extraction never sees the form, so it can't simply echo it.
- **"What if the CRM is down for an hour?"** Approval is unaffected, deliveries retry with backoff, then wait in *Needs attention*. Retrying never creates a duplicate.
- **"How does this scale?"** See [performance.md](performance.md). Model latency would dominate. The next steps are SQS batching, more worker processes, and push-based outbox delivery instead of polling.
