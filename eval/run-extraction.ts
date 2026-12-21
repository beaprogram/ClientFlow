/**
 * Runs an extractor over the labelled documents in eval/dataset and scores it.
 *
 *   ANTHROPIC_API_KEY=... npm run eval:extraction -- --confirm-paid [--model claude-opus-5-5] [--limit 4]
 *
 * This calls a paid API (32 documents, one request each), so it refuses to start without
 * --confirm-paid. There is deliberately no stub option: the stub extractor copies the submitted form,
 * so scoring it would measure nothing.
 *
 * Reports, per field and overall: precision, recall and F1 against the labels; hallucinations (a value
 * where the document shows none); structured-output validity; whether quoted source text appears in
 * the document; errors; and latency. Writes eval/results/extraction-<model>-<date>.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createClaudeExtractor } from '../apps/worker/src/extractors/claude.js';
import { extractionResultSchema, type Extractor } from '../apps/worker/src/extractors/types.js';
import type { LabelledDocument } from './dataset/make-dataset.js';
import { add, countField, percentile, precisionRecall, quoteIsGrounded, round, type Field, type FieldCounts } from './scoring.js';

const FIELDS: Record<LabelledDocument['kind'], Field[]> = { id_document: ['name', 'document_date'], proof_of_address: ['name', 'address', 'document_date'] };

export async function evaluate(extractor: Extractor, documents: LabelledDocument[], read: (file: string) => Uint8Array) {
  const zero: FieldCounts = { truePositive: 0, falsePositive: 0, falseNegative: 0, correctAbsent: 0 };
  const counts: Record<Field, FieldCounts> = { name: { ...zero }, address: { ...zero }, document_date: { ...zero } };
  let valid = 0, errors = 0, quotes = 0, groundedQuotes = 0, hallucinations = 0;
  const latencies: number[] = [];
  const rows = [];
  for (const doc of documents) {
    const started = performance.now();
    try {
      // No hints: a real extractor reads the document, not the form.
      const raw = await extractor.extract({ bytes: read(doc.file), filename: doc.file, mime: 'application/pdf', kind: doc.kind, attempt: 1, hints: {} });
      latencies.push(performance.now() - started);
      const parsed = extractionResultSchema.safeParse(raw);
      if (parsed.success) valid += 1;
      const fields = parsed.success ? parsed.data.fields : [];
      const row: Record<string, unknown> = { file: doc.file, features: doc.features };
      for (const field of FIELDS[doc.kind]) {
        const got = fields.find((f) => f.field === field);
        const c = countField(doc.gold[field] ?? null, got?.value, field);
        counts[field] = add(counts[field], c);
        if ((doc.gold[field] ?? null) === null && got?.value?.trim()) hallucinations += 1;
        if (got?.value) {
          quotes += 1;
          if (quoteIsGrounded(doc.text, got.sourceText)) groundedQuotes += 1;
        }
        row[field] = { gold: doc.gold[field] ?? null, predicted: got?.value ?? null, correct: c.truePositive + c.correctAbsent === 1, confidence: got?.confidence ?? null };
      }
      rows.push(row);
    } catch (err) {
      errors += 1;
      rows.push({ file: doc.file, error: (err as Error).message });
    }
  }
  const total = Object.values(counts).reduce(add, { ...zero });
  return {
    documents: documents.length,
    overall: precisionRecall(total),
    byField: Object.fromEntries(Object.entries(counts).map(([f, c]) => [f, { ...precisionRecall(c), ...c }])),
    hallucinations,
    structuredOutputValid: round(valid / documents.length),
    quotesGrounded: quotes ? round(groundedQuotes / quotes) : null,
    errors,
    latencyMs: { p50: Math.round(percentile(latencies, 50)), p95: Math.round(percentile(latencies, 95)) },
    rows,
  };
}

async function main() {
  const { values } = parseArgs({ options: { 'confirm-paid': { type: 'boolean' }, model: { type: 'string' }, limit: { type: 'string' } } });
  if (!values['confirm-paid']) {
    console.error('This sends every evaluation document to a paid API. Re-run with --confirm-paid to proceed.');
    process.exit(2);
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY is not set.');
    process.exit(2);
  }
  const { documents } = JSON.parse(readFileSync(new URL('./dataset/labels.json', import.meta.url), 'utf8')) as { documents: LabelledDocument[] };
  const chosen = values.limit ? documents.slice(0, Number(values.limit)) : documents;
  const extractor = createClaudeExtractor({ model: values.model });
  const report = await evaluate(extractor, chosen, (f) => readFileSync(new URL(`./dataset/documents/${f}`, import.meta.url)));
  const out = new URL(`./results/extraction-${extractor.name.replace(/[^a-z0-9.-]+/gi, '_')}-${new Date().toISOString().slice(0, 10)}.json`, import.meta.url);
  writeFileSync(out, JSON.stringify({ extractor: extractor.name, runAt: new Date().toISOString(), ...report }, null, 2) + '\n');
  console.log(JSON.stringify({ extractor: extractor.name, ...report, rows: undefined }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
