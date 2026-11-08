import { describe, expect, it } from 'vitest';
import { compareAddresses, compareNames, normalizeText, parseIsoDate } from './matching.js';

describe('normalizeText', () => {
  it('ignores case, accents, punctuation and extra spaces', () => {
    expect(normalizeText('  José   O’Brien-Smith ')).toBe('jose o brien smith');
  });
});

describe('compareNames', () => {
  it.each([
    ['Maya Chen', 'MAYA CHEN'],
    ['Maya Chen', '  maya   chen '],
    ['Maya Chen', 'CHEN, MAYA'],
    ['José García', 'Jose Garcia'],
  ])('%s ≈ %s → match', (a, b) => expect(compareNames(a, b)).toBe('match'));

  it.each([
    ['Maya Chen', 'Maya L. Chen'],
    ['Maya Lin Chen', 'Maya Chen'],
    ['Maya Chen', 'Maya Chenn'],
  ])('%s vs %s → ambiguous', (a, b) => expect(compareNames(a, b)).toBe('ambiguous'));

  it.each([
    ['Maya Chen', 'Sam Rivera'],
    ['Maya Chen', 'Maya'],
    ['Maya Chen', ''],
  ])('%s vs %s → mismatch', (a, b) => expect(compareNames(a, b)).toBe('mismatch'));
});

describe('compareAddresses', () => {
  const form = '742 Evergreen Terrace, Springfield, OR 97403, United States';

  it.each([
    '742 EVERGREEN TERRACE, SPRINGFIELD, OR 97403',
    '742 Evergreen Ter., Springfield, Oregon 97403, USA',
    '742  evergreen terrace springfield or 97403 united states',
  ])('matches formatting variants: %s', (b) => expect(compareAddresses(form, b)).toBe('match'));

  it('flags an extra unit number as ambiguous', () => {
    expect(compareAddresses(form, '742 Evergreen Terrace, Apt 2, Springfield, OR 97403')).toBe('ambiguous');
  });

  it('flags a likely typo as ambiguous', () => {
    expect(compareAddresses(form, '742 Evergreen Terace, Springfield, OR 97403')).toBe('ambiguous');
  });

  it('flags a different address as a mismatch', () => {
    expect(compareAddresses(form, '1200 Harbor Boulevard, Apt 4B, Portland, OR 97201, United States')).toBe('mismatch');
  });
});

describe('parseIsoDate', () => {
  it('parses valid ISO dates and rejects others', () => {
    expect(parseIsoDate('2026-10-19')?.toISOString()).toBe('2026-10-19T00:00:00.000Z');
    expect(parseIsoDate('2026-02-30')).toBeNull();
    expect(parseIsoDate('19 Oct 2026')).toBeNull();
  });
});
