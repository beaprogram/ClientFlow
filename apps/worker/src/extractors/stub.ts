import { formatAddress } from '@clientflow/shared';
import type { ExtractionResult, Extractor } from './types.js';

/**
 * Deterministic stand-in for OCR + LLM extraction (Phase 2). It echoes the
 * submitted form values so the happy path is clean, and reacts to filename tags
 * so failure paths can be demonstrated on purpose:
 *
 *   *_fail.*      always throws (exercises retries → dead-letter → manual retry)
 *   *_flaky.*     throws on the first attempt only (exercises automatic retry)
 *   *_mismatch.*  returns a different address on the proof of address
 *   *_slow.*      waits a few seconds so progress states are visible
 *   *_stale.*     proof of address dated ~8 months ago (fails the recency check)
 *   *_missing.*   no name could be read (missing-field issue)
 *   *_lowconf.*   low-confidence extraction (warning)
 */
export function createStubExtractor(opts: { slowMs?: number } = {}): Extractor {
  return {
    name: 'stub',
    async extract({ filename, kind, attempt, hints }) {
      const tag = filename.toLowerCase();
      if (tag.includes('_slow')) await new Promise((r) => setTimeout(r, opts.slowMs ?? 4000));
      if (tag.includes('_fail')) throw new Error('Simulated extraction failure: text could not be read');
      if (tag.includes('_flaky') && attempt < 2) throw new Error('Simulated transient extraction error');

      const name = tag.includes('_missing') ? null : (hints.legalName ?? null);
      const confidence = tag.includes('_lowconf') ? 0.42 : 0.97;
      const fields: ExtractionResult['fields'] = [
        { field: 'name', value: name, sourcePage: 1, sourceText: name ? `Name: ${name.toUpperCase()}` : null, confidence: name ? confidence : 0 },
      ];
      if (kind === 'id_document') {
        fields.push({ field: 'document_date', value: '2022-06-15', sourcePage: 1, sourceText: 'Date of issue: 15 JUN 2022', confidence: 0.95 });
      } else {
        const address = tag.includes('_mismatch')
          ? '1200 Harbor Boulevard, Apt 4B, Portland, OR 97201, United States'
          : formatAddress(hints);
        const date = new Date(Date.now() - (tag.includes('_stale') ? 240 : 20) * 24 * 3600 * 1000).toISOString().slice(0, 10);
        fields.push(
          { field: 'address', value: address || null, sourcePage: 1, sourceText: address ? `Service address: ${address}` : null, confidence: 0.91 },
          { field: 'document_date', value: date, sourcePage: 1, sourceText: `Statement date: ${date}`, confidence: 0.93 },
        );
      }
      return { fields };
    },
  };
}
