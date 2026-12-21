import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Extractor } from '../apps/worker/src/extractors/types.js';
import type { LabelledDocument } from './dataset/make-dataset.js';
import { evaluate } from './run-extraction.js';
import { confusion, countField, percentile, precisionRecall, quoteIsGrounded, sameValue } from './scoring.js';

const labels = JSON.parse(readFileSync(new URL('./dataset/labels.json', import.meta.url), 'utf8')) as { documents: LabelledDocument[] };

describe('evaluation dataset', () => {
  it('has at least 30 labelled documents, each with its PDF', () => {
    expect(labels.documents.length).toBeGreaterThanOrEqual(30);
    for (const d of labels.documents) expect(existsSync(new URL(`./dataset/documents/${d.file}`, import.meta.url))).toBe(true);
  });

  it('labels only values that are printed on the page', () => {
    for (const d of labels.documents) {
      if (d.gold.document_date) expect(d.text).toMatch(/Statement date|Date of issue/);
      if (d.gold.address) expect(d.text.replace(/\n/g, ', ')).toContain(d.gold.address.split(',')[0]);
    }
  });

  it('shares no file with the demo samples', () => {
    for (const d of labels.documents) expect(existsSync(new URL(`../samples/${d.file}`, import.meta.url))).toBe(false);
  });
});

describe('scoring', () => {
  it('accepts formatting differences a reviewer would accept', () => {
    expect(sameValue('name', 'Kwame Asante', 'ASANTE KWAME')).toBe(true);
    expect(sameValue('address', '12 Copper Lane, Missoula, MT 59801, United States', '12 Copper Ln, Missoula, Montana 59801')).toBe(true);
    expect(sameValue('document_date', '2026-01-05', '2026-01-05')).toBe(true);
    expect(sameValue('document_date', '2026-01-05', '2026-05-01')).toBe(false);
  });

  it('counts a value where the document has none as a false positive', () => {
    expect(countField(null, 'Someone', 'name')).toMatchObject({ falsePositive: 1, falseNegative: 0 });
    expect(countField(null, null, 'name')).toMatchObject({ correctAbsent: 1 });
    expect(countField('A B', 'C D', 'name')).toMatchObject({ falsePositive: 1, falseNegative: 1 });
  });

  it('computes precision, recall and F1', () => {
    expect(precisionRecall({ truePositive: 8, falsePositive: 2, falseNegative: 2, correctAbsent: 0 })).toEqual({ precision: 0.8, recall: 0.8, f1: 0.8 });
  });

  it('checks quoted source text against the document', () => {
    expect(quoteIsGrounded('Statement date:  January 5, 2026', 'statement date: january 5, 2026')).toBe(true);
    expect(quoteIsGrounded('Statement date: January 5, 2026', 'Issued 5 Jan')).toBe(false);
  });

  it('reports the two review-relevant error rates', () => {
    const c = confusion([
      { expected: 'mismatch', predicted: 'match' },
      { expected: 'mismatch', predicted: 'ambiguous' },
      { expected: 'match', predicted: 'mismatch' },
      { expected: 'match', predicted: 'match' },
    ]);
    expect(c).toMatchObject({ accuracy: 0.25, mismatchesCaught: 0.5, mismatchesAccepted: 1, matchesBlocked: 1 });
  });

  it('takes percentiles of latency', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
  });
});

describe('extraction runner', () => {
  it('scores an extractor end to end without calling any API', async () => {
    const docs = labels.documents.slice(0, 2);
    // A fake that is right about names and wrong about everything else, to exercise the scoring path.
    const fake: Extractor = {
      name: 'fake',
      async extract({ filename }) {
        const d = docs.find((x) => x.file === filename)!;
        return { fields: [
          { field: 'name', value: d.gold.name, sourcePage: 1, sourceText: d.text.split('\n')[1] ?? null, confidence: 0.9 },
          { field: 'document_date', value: '1999-01-01', sourcePage: 1, sourceText: 'made up', confidence: 0.9 },
        ] };
      },
    };
    const report = await evaluate(fake, docs, () => new Uint8Array());

    expect(report.byField.name).toMatchObject({ precision: 1, recall: 1 });
    expect(report.byField.document_date).toMatchObject({ precision: 0, recall: 0 });
    expect(report.byField.address).toMatchObject({ falseNegative: 1 });
    expect(report.structuredOutputValid).toBe(1);
    expect(report.errors).toBe(0);
  });
});
