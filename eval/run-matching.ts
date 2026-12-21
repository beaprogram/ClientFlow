/**
 * Evaluates the name and address comparators that decide whether a review issue is raised
 * (packages/shared/src/matching.ts) against hand-labelled pairs. Free and deterministic.
 *
 *   npm run eval:matching            prints a summary and writes eval/results/matching.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { compareAddresses, compareNames, type MatchResult } from '@clientflow/shared';
import { confusion } from './scoring.js';

interface Pair { submitted: string; extracted: string; expected: MatchResult; why: string }
const data = JSON.parse(readFileSync(new URL('./matching-pairs.json', import.meta.url), 'utf8')) as { names: Pair[]; addresses: Pair[] };

function run(pairs: Pair[], compare: (a: string, b: string) => MatchResult) {
  const rows = pairs.map((p) => ({ ...p, predicted: compare(p.submitted, p.extracted) }));
  return { pairs: rows.length, ...confusion(rows), disagreements: rows.filter((r) => r.predicted !== r.expected) };
}

const report = { names: run(data.names, compareNames), addresses: run(data.addresses, compareAddresses) };
writeFileSync(new URL('./results/matching.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');

for (const [label, r] of Object.entries(report)) {
  console.log(`${label}: ${r.pairs} pairs, accuracy ${r.accuracy}, real differences sent to review ${r.mismatchesCaught}, ` +
    `real differences auto-accepted ${r.mismatchesAccepted}, same values blocked ${r.matchesBlocked}`);
  for (const d of r.disagreements) console.log(`  expected ${d.expected}, got ${d.predicted}: "${d.submitted}" vs "${d.extracted}" (${d.why})`);
}
