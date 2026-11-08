import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const sample = (name: string) => fileURLToPath(new URL(`../../../samples/${name}`, import.meta.url));

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('demo-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
}

test('client submits, ops reviews a mismatch, corrects a field and approves', async ({ page }) => {
  // --- Client ---
  await signIn(page, 'maya@clientflow.test');
  await expect(page.getByRole('heading', { name: 'Open your account' })).toBeVisible();

  // Inline validation: clear the prefilled email and try to submit.
  await page.getByLabel('Email address').fill('');
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByText('Enter your email address.').first()).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveAttribute('aria-invalid', 'true');

  await page.getByLabel('Email address').fill('maya.chen@example.com');
  await page.getByLabel('Phone number').fill('+1 415 555 0134');
  await page.getByLabel('Date of birth').fill('1990-04-12');
  await page.getByLabel('Street address').fill('742 Evergreen Terrace');
  await page.getByLabel('City').fill('Springfield');
  await page.getByLabel('State or region').fill('OR');
  await page.getByLabel('Postal code').fill('97403');
  await page.getByLabel('Country').fill('United States');

  await page.getByLabel('Identification document', { exact: true }).setInputFiles(sample('maya_id.pdf'));
  await expect(page.getByText('✓ maya_id.pdf')).toBeVisible();
  await page.getByLabel('Proof of address', { exact: true }).setInputFiles(sample('maya_poa_mismatch.pdf'));
  await expect(page.getByText('✓ maya_poa_mismatch.pdf')).toBeVisible();

  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByRole('heading', { name: 'Your application' })).toBeVisible();
  // The worker processes in the background; the page polls until done.
  await expect(page.getByText('A member of our team is reviewing your application.')).toBeVisible({ timeout: 20_000 });
  await signOut(page);

  // --- Operations ---
  await signIn(page, 'ops@clientflow.test');
  await page.getByLabel('Status').selectOption('needs_review');
  await page.getByRole('link', { name: 'Maya Chen' }).click();
  await expect(page.getByRole('heading', { name: 'Maya Chen' })).toBeVisible();

  // The address check raised a blocking issue; approval is disabled until it's handled.
  const issues = page.getByRole('region', { name: /Needs attention/ });
  await expect(issues.getByText(/Address on the proof of address .* does not match/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toBeDisabled();

  // "Show" jumps to the field on the right document.
  await issues.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('tab', { name: /Proof of address/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Address mismatch')).toBeVisible();
  await expect(page.locator('iframe[title="maya_poa_mismatch.pdf (PDF)"]')).toBeVisible();

  // Reviewer decides it's an extraction error and corrects it.
  const address = page.getByLabel('Reviewed Address');
  await address.fill('742 Evergreen Terrace, Springfield, OR 97403, United States');
  await address.locator('..').getByRole('button', { name: 'Save' }).click();
  // Re-running the checks resolves the issue automatically.
  await expect(page.getByText('Address mismatch')).toHaveCount(0);
  await expect(issues.getByText('All issues are resolved.')).toBeVisible();
  await expect(page.getByText(/Corrected Address \(Proof of address\)/)).toBeVisible();

  await page.getByLabel('Add a note').fill('Statement shows a previous address; client confirmed current address by phone.');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.locator('.timeline').getByText(/client confirmed current address/)).toBeVisible();

  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Confirm approval' }).click();
  await expect(page.locator('.review-actions').getByText('Approved')).toBeVisible();
  await expect(page.getByText('Application approved. It will be sent to the CRM in the background.')).toBeVisible();
  await expect(page.locator('.timeline').getByText('Application approved', { exact: true })).toBeVisible();
  // The worker delivers the approved record to the mock CRM in the background.
  const crm = page.getByRole('region', { name: 'CRM delivery' });
  await expect(crm.getByText('Delivered', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(crm.getByText(/as crm_[0-9a-f]+ after 1 attempt/)).toBeVisible();
  await signOut(page);

  // --- Client sees the outcome ---
  await signIn(page, 'maya@clientflow.test');
  await expect(page.getByText('Your application has been approved.')).toBeVisible();
});

test('the form autosaves, and review tabs work from the keyboard', async ({ page }) => {
  await signIn(page, 'jordan@clientflow.test');
  await page.getByLabel('City').fill('Eugene');
  await expect(page.getByText('All changes saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('City')).toHaveValue('Eugene');

  // Upload is a single tab stop: the visible button, not the hidden file input.
  await page.getByLabel('Country').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Choose file for Identification document' })).toBeFocused();
  await signOut(page);

  await signIn(page, 'ops@clientflow.test');
  await page.getByRole('link', { name: 'Maya Chen' }).click();
  const idTab = page.getByRole('tab', { name: /Identification document/ });
  await idTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Proof of address/ })).toBeFocused();
  await expect(page.getByRole('tab', { name: /Proof of address/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(idTab).toBeFocused();
  await expect(page).toHaveTitle(/Review: Maya Chen · ClientFlow/);
});

test('another client cannot open the ops dashboard @mobile', async ({ page }) => {
  await signIn(page, 'sam@clientflow.test');
  await expect(page.getByRole('heading', { name: 'Open your account' })).toBeVisible();
  await page.goto('/ops');
  await expect(page).toHaveURL(/\/apply$/);
});
