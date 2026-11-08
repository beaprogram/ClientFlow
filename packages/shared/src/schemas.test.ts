import { describe, expect, it } from 'vitest';
import { formatAddress, onboardingFormSchema, uploadRequestSchema } from './schemas.js';

const valid = {
  legalName: 'Maya Chen',
  email: 'maya.chen@example.com',
  phone: '+1 415 555 0134',
  dateOfBirth: '1990-04-12',
  addressLine1: '742 Evergreen Terrace',
  addressLine2: '',
  city: 'Springfield',
  region: 'OR',
  postalCode: '97403',
  country: 'United States',
};

describe('onboardingFormSchema', () => {
  it('accepts a complete form', () => {
    expect(onboardingFormSchema.safeParse(valid).success).toBe(true);
  });

  it('explains a missing email beside the email field', () => {
    const r = onboardingFormSchema.safeParse({ ...valid, email: '' });
    expect(r.success).toBe(false);
    const issue = r.error!.issues.find((i) => i.path[0] === 'email');
    expect(issue?.message).toBe('Enter your email address.');
  });

  it('rejects an under-18 date of birth', () => {
    const year = new Date().getFullYear() - 10;
    const r = onboardingFormSchema.safeParse({ ...valid, dateOfBirth: `${year}-01-01` });
    expect(r.success).toBe(false);
  });

  it('trims whitespace', () => {
    const r = onboardingFormSchema.parse({ ...valid, legalName: '  Maya Chen  ' });
    expect(r.legalName).toBe('Maya Chen');
  });
});

describe('uploadRequestSchema', () => {
  it('rejects unsupported types and oversized files', () => {
    expect(uploadRequestSchema.safeParse({ kind: 'id_document', filename: 'a.exe', mime: 'application/x-msdownload', size: 10 }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ kind: 'id_document', filename: 'a.pdf', mime: 'application/pdf', size: 11 * 1024 * 1024 }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ kind: 'id_document', filename: 'a.pdf', mime: 'application/pdf', size: 1024 }).success).toBe(true);
  });
});

describe('formatAddress', () => {
  it('joins parts and skips blanks', () => {
    expect(formatAddress(valid)).toBe('742 Evergreen Terrace, Springfield, OR 97403, United States');
  });
});
