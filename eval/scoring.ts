/** Metrics for the ClientFlow evaluations. Pure functions, unit-tested in packages/shared/src/eval-scoring.test.ts. */
import { addressTokens, normalizeText, type MatchResult } from '@clientflow/shared';

export type Field = 'name' | 'address' | 'document_date';

/** Equal after the normalisation a reviewer would accept as the same value. */
export function sameValue(field: Field, gold: string, predicted: string): boolean {
  if (field === 'document_date') return gold.trim() === predicted.trim();
  if (field === 'address') return addressTokens(gold).join(' ') === addressTokens(predicted).join(' ');
  const tokens = (s: string) => normalizeText(s).split(' ').filter(Boolean).sort().join(' ');
  return tokens(gold) === tokens(predicted);
}

export interface FieldCounts { truePositive: number; falsePositive: number; falseNegative: number; correctAbsent: number }

/**
 * Per-field counts. A prediction counts as correct only if it equals the gold value. A value predicted
 * where the document shows none is a false positive (a hallucination); a wrong value is both a false
 * positive and a false negative.
 */
export function countField(gold: string | null, predicted: string | null | undefined, field: Field): FieldCounts {
  const c = { truePositive: 0, falsePositive: 0, falseNegative: 0, correctAbsent: 0 };
  const p = predicted?.trim() ? predicted : null;
  if (gold === null && p === null) c.correctAbsent = 1;
  else if (gold === null) c.falsePositive = 1;
  else if (p === null) c.falseNegative = 1;
  else if (sameValue(field, gold, p)) c.truePositive = 1;
  else { c.falsePositive = 1; c.falseNegative = 1; }
  return c;
}

export function add(a: FieldCounts, b: FieldCounts): FieldCounts {
  return {
    truePositive: a.truePositive + b.truePositive, falsePositive: a.falsePositive + b.falsePositive,
    falseNegative: a.falseNegative + b.falseNegative, correctAbsent: a.correctAbsent + b.correctAbsent,
  };
}

export function precisionRecall(c: FieldCounts) {
  const precision = c.truePositive + c.falsePositive ? c.truePositive / (c.truePositive + c.falsePositive) : 1;
  const recall = c.truePositive + c.falseNegative ? c.truePositive / (c.truePositive + c.falseNegative) : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision: round(precision), recall: round(recall), f1: round(f1) };
}

/** Whether quoted source text really appears in the document (whitespace-insensitive). */
export function quoteIsGrounded(documentText: string, quote: string | null | undefined): boolean {
  if (!quote) return false;
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  return squash(documentText).includes(squash(quote));
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export const OUTCOMES: MatchResult[] = ['match', 'ambiguous', 'mismatch'];

/** Confusion matrix (expected → predicted) and the two rates that matter for review. */
export function confusion(pairs: { expected: MatchResult; predicted: MatchResult }[]) {
  const matrix = Object.fromEntries(OUTCOMES.map((e) => [e, Object.fromEntries(OUTCOMES.map((p) => [p, 0]))])) as Record<MatchResult, Record<MatchResult, number>>;
  for (const { expected, predicted } of pairs) matrix[expected][predicted] += 1;
  const total = pairs.length;
  const correct = OUTCOMES.reduce((n, o) => n + matrix[o][o], 0);
  const mismatches = OUTCOMES.reduce((n, o) => n + matrix.mismatch[o], 0);
  const flaggedForReview = (e: MatchResult) => matrix[e].ambiguous + matrix[e].mismatch;
  return {
    matrix,
    accuracy: round(correct / total),
    /** Real differences that were at least sent to a person. Missing one is the costly error. */
    mismatchesCaught: round(mismatches ? flaggedForReview('mismatch') / mismatches : 1),
    /** Real differences auto-accepted as a match. */
    mismatchesAccepted: matrix.mismatch.match,
    /** Same-value pairs blocked as a mismatch: extra work for the reviewer. */
    matchesBlocked: matrix.match.mismatch,
  };
}

export const round = (x: number) => Math.round(x * 1000) / 1000;
