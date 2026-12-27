import { zodResolver } from '@hookform/resolvers/zod';
import { onboardingFormSchema } from '@clientflow/shared';
import { expect, test } from 'vitest';

// The form library and Zod are updated separately. When they do not fit, the form fails without a message.
test('an empty form gives a message for each field', async () => {
  const result = await zodResolver(onboardingFormSchema)({ email: '' } as never, undefined, {
    fields: {},
    shouldUseNativeValidation: false,
  });

  expect(result.errors).toMatchObject({ email: { message: 'Enter your email address.' } });
});
