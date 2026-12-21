# Evaluation

Two evaluations, kept apart from the demo samples in `samples/` (which were used while building the
extractor). Everything here is synthetic: invented people, addresses and companies.

| Evaluation | What it measures | Cost | Status |
| --- | --- | --- | --- |
| Matching rules | Whether the name and address comparators raise the right review issue | Free, deterministic | Run, results below |
| Extraction | How well the Claude extractor reads fields from documents | Paid API, 32 requests | **Not run yet**: needs an API key and approval to spend |

## Matching rules

`matching-pairs.json` holds 25 name pairs and 25 address pairs, each labelled by hand with the outcome a
careful reviewer would want before the comparators were run: `match`, `ambiguous` (warning, a person
confirms) or `mismatch` (blocking).

```bash
npm run eval:matching      # writes eval/results/matching.json
```

Result on 21 December 2026:

| | Pairs | Agreement with labels | Real differences sent to a person | Real differences auto-accepted | Same values blocked |
| --- | --- | --- | --- | --- | --- |
| Names | 25 | 92% | 100% (3 of 3) | 0 | 0 |
| Addresses | 25 | 80% | 100% (9 of 9) | 0 | 0 |

What the disagreements show:

- **No real difference was auto-accepted**, and no identical value was blocked. Every error is in how
  strongly a difference is flagged.
- **Four real address differences are only warnings**, not blocking issues: a transposed house number
  (58 vs 85), a different unit (3 vs 5), a different house number (1870 vs 1807) and a different
  street type (Pkwy vs Rd). The comparator treats "same postal code, mostly the same words" as
  probably the same address. A reviewer still sees each one, but could approve it too quickly.
- A title (`Mx.`) and an apartment written as `#12C` are flagged as warnings when they could match.
- `Seun` for `Oluwaseun` is blocked; a person would treat it as a short form.

50 pairs is a small set written by the same process that built the comparators, so treat these as a
check of known cases, not an accuracy estimate.

## Extraction

`dataset/` holds 32 labelled documents: an identity card and a utility bill for each of 16 fictional
applicants (`npm run eval:dataset` regenerates them). They vary on purpose: five date formats,
surname-first and all-caps names, birth, expiry, due and period-end dates as distractors, addresses over
three or four lines, an address on page 2, an identity card with no name, a rotated page, and one bill
for a different address than the applicant's.

```bash
ANTHROPIC_API_KEY=... npm run eval:extraction -- --confirm-paid [--model <model>] [--limit 4]
```

The runner sends each document with no form values, so the extractor has to read the page. It reports
precision, recall and F1 per field, values given where the document has none, structured-output
validity, whether the quoted source text appears on the page, errors, and p50/p95 latency, and writes
`results/extraction-<model>-<date>.json`. It refuses to start without `--confirm-paid`.

It has no stub option on purpose: the stub extractor copies the submitted form, so scoring it would
measure nothing. The scoring code is unit-tested with a fake extractor in `scoring.test.ts`.
