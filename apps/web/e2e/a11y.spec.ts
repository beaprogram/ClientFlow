import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

/** WCAG 2.1 A/AA automated audit of every main screen, in the states users actually see. */
const sample = (name: string) => fileURLToPath(new URL(`../../../samples/${name}`, import.meta.url));

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const summary = results.violations.map((v) => `${v.id} (${v.impact}): ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
  expect(summary, `${label} has accessibility violations`).toEqual([]);
}

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('demo-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('every screen passes an automated WCAG 2.1 AA audit', async ({ page }) => {
  await page.goto('/login');
  await audit(page, 'Login');

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await audit(page, 'Login with error');

  await signIn(page, 'priya@clientflow.test');
  await expect(page.getByRole('heading', { name: 'Open your account' })).toBeVisible();
  await audit(page, 'Onboarding form');

  await page.getByLabel('Email address').fill('');
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByText('Some fields need attention.')).toBeVisible();
  await audit(page, 'Onboarding form with errors');

  for (const [label, value] of [['Email address', 'priya.patel@example.com'], ['Phone number', '+1 503 555 0199'], ['Date of birth', '1985-09-30'], ['Street address', '742 Evergreen Terrace'], ['City', 'Springfield'], ['State or region', 'OR'], ['Postal code', '97403'], ['Country', 'United States']] as const) {
    await page.getByLabel(label).fill(value);
  }
  await page.getByLabel('Identification document', { exact: true }).setInputFiles(sample('maya_id.pdf'));
  await expect(page.getByText('✓ maya_id.pdf')).toBeVisible();
  await page.getByLabel('Proof of address', { exact: true }).setInputFiles(sample('maya_poa_mismatch.pdf'));
  await expect(page.getByText('✓ maya_poa_mismatch.pdf')).toBeVisible();
  await audit(page, 'Onboarding form with uploads');

  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByText('A member of our team is reviewing your application.')).toBeVisible({ timeout: 20_000 });
  await audit(page, 'Client status');

  await page.getByRole('button', { name: 'Sign out' }).click();
  // Let the sign-out navigation finish, or the next page.goto can be aborted by it.
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await signIn(page, 'ops@clientflow.test');
  await expect(page.getByRole('link', { name: 'Priya Patel' })).toBeVisible();
  await audit(page, 'Ops dashboard');

  await page.getByRole('link', { name: 'Priya Patel' }).click();
  await expect(page.getByRole('region', { name: /Needs attention/ })).toBeVisible();
  await audit(page, 'Review workspace with issues');

  await page.getByRole('button', { name: 'Request information' }).click();
  await audit(page, 'Request information form');
});
