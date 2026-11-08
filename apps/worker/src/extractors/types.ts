import { z } from 'zod';
import { EXTRACTED_FIELD_NAMES, type DocumentKind, type OnboardingForm } from '@clientflow/shared';

export interface ExtractionInput {
  bytes: Uint8Array;
  filename: string;
  mime: string;
  kind: DocumentKind;
  attempt: number;
  /** Submitted form values. Only the stub uses these; a real extractor reads the document. */
  hints: Partial<OnboardingForm>;
}

export const extractionResultSchema = z.object({
  fields: z.array(
    z.object({
      field: z.enum(EXTRACTED_FIELD_NAMES),
      value: z.string().nullable(),
      sourcePage: z.number().int().positive().nullable(),
      sourceText: z.string().nullable(),
      confidence: z.number().min(0).max(1).nullable(),
    }),
  ),
});
export type ExtractionResult = z.infer<typeof extractionResultSchema>;

export interface Extractor {
  name: string;
  extract(input: ExtractionInput): Promise<ExtractionResult>;
}

/** An extraction failure that retrying won't fix (bad request, refusal, bad credentials). */
export class PermanentExtractionError extends Error {
  readonly permanent = true;
}
