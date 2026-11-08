import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { createClaudeExtractor } from '../src/extractors/claude.js';
import { PermanentExtractionError, type ExtractionInput } from '../src/extractors/types.js';

/** A client whose only used method is beta.messages.parse. No network. */
function fakeClient(parse: (params: Record<string, unknown>) => Promise<unknown>) {
  const fn = vi.fn(parse);
  return { client: { beta: { messages: { parse: fn } } } as unknown as Anthropic, parse: fn };
}

const input = (over: Partial<ExtractionInput> = {}): ExtractionInput => ({
  bytes: new TextEncoder().encode('%PDF-1.4 sample'),
  filename: 'poa.pdf',
  mime: 'application/pdf',
  kind: 'proof_of_address',
  attempt: 1,
  hints: { legalName: 'Maya Chen' },
  ...over,
});

/** The parts of the request these tests inspect. */
type SentParams = {
  model: string;
  fallbacks: unknown;
  betas: string[];
  output_config: { effort: string; format: { schema: { properties: Record<string, unknown> } } };
  messages: { content: { type: string; text?: string; source?: { data: string; media_type: string } }[] }[];
};
const sent = (parse: ReturnType<typeof fakeClient>['parse']) => parse.mock.calls[0]![0] as unknown as SentParams;

const ok = (parsed: unknown) => async () => ({ stop_reason: 'end_turn', stop_details: null, parsed_output: parsed });

describe('Claude extractor', () => {
  it('sends the PDF as a document block with a per-kind schema and maps the result', async () => {
    const { client, parse } = fakeClient(
      ok({
        name: { value: ' Maya Chen ', source_page: 1, source_text: 'MAYA CHEN', confidence: 0.98 },
        address: { value: '742 Evergreen Terrace, Springfield, OR 97403', source_page: 1, source_text: 'Service address: 742 Evergreen Terrace', confidence: 1.4 },
        document_date: { value: null, source_page: null, source_text: null, confidence: 0.1 },
      }),
    );
    const result = await createClaudeExtractor({ client }).extract(input());

    const params = sent(parse);
    expect(params.model).toBe('claude-opus-5-5');
    expect(params.fallbacks).toBe('default');
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(params.output_config.effort).toBe('medium');
    expect(Object.keys(params.output_config.format.schema.properties)).toEqual(['name', 'address', 'document_date']);
    const [doc, text] = params.messages[0]!.content;
    expect(doc).toMatchObject({ type: 'document', source: { type: 'base64', media_type: 'application/pdf' } });
    expect(Buffer.from(doc!.source!.data, 'base64').toString()).toBe('%PDF-1.4 sample');
    expect(text!.text).toMatch(/proof of address/);
    // Form values are never sent to the model; extraction is independent of what the client typed.
    expect(JSON.stringify(params)).not.toContain('Maya Chen');

    expect(result.fields).toEqual([
      { field: 'name', value: 'Maya Chen', sourcePage: 1, sourceText: 'MAYA CHEN', confidence: 0.98 },
      { field: 'address', value: '742 Evergreen Terrace, Springfield, OR 97403', sourcePage: 1, sourceText: 'Service address: 742 Evergreen Terrace', confidence: 1 },
      { field: 'document_date', value: null, sourcePage: null, sourceText: null, confidence: 0.1 },
    ]);
  });

  it('sends images as image blocks and asks only for ID fields', async () => {
    const { client, parse } = fakeClient(
      ok({ name: { value: 'Maya Chen', source_page: 1, source_text: 'x', confidence: 0.9 }, document_date: { value: '2022-06-15', source_page: 1, source_text: 'y', confidence: 0.9 } }),
    );
    await createClaudeExtractor({ client, model: 'claude-sonnet-5-5', effort: 'low' }).extract(input({ kind: 'id_document', mime: 'image/png', filename: 'id.png' }));
    const params = sent(parse);
    expect(params.model).toBe('claude-sonnet-5-5');
    expect(params.messages[0]!.content[0]).toMatchObject({ type: 'image', source: { media_type: 'image/png' } });
    expect(Object.keys(params.output_config.format.schema.properties)).toEqual(['name', 'document_date']);
  });

  it('treats a refusal as permanent', async () => {
    const { client } = fakeClient(async () => ({ stop_reason: 'refusal', stop_details: { category: 'general_harms' }, parsed_output: null }));
    await expect(createClaudeExtractor({ client }).extract(input())).rejects.toBeInstanceOf(PermanentExtractionError);
  });

  it('treats a rejected request as permanent but lets rate limits retry', async () => {
    const bad = fakeClient(async () => {
      throw new Anthropic.BadRequestError(400, { type: 'error' }, 'Could not process PDF', new Headers());
    });
    await expect(createClaudeExtractor({ client: bad.client }).extract(input())).rejects.toBeInstanceOf(PermanentExtractionError);

    const limited = fakeClient(async () => {
      throw new Anthropic.RateLimitError(429, { type: 'error' }, 'rate limited', new Headers());
    });
    const err = await createClaudeExtractor({ client: limited.client }).extract(input()).catch((e) => e);
    expect(err).toBeInstanceOf(Anthropic.RateLimitError);
    expect(err).not.toBeInstanceOf(PermanentExtractionError);
  });

  it('fails (retryably) on missing or truncated output', async () => {
    const empty = fakeClient(ok(null));
    await expect(createClaudeExtractor({ client: empty.client }).extract(input())).rejects.toThrow(/no structured output/);
    const cut = fakeClient(async () => ({ stop_reason: 'max_tokens', parsed_output: null }));
    await expect(createClaudeExtractor({ client: cut.client }).extract(input())).rejects.toThrow(/truncated/);
  });
});
