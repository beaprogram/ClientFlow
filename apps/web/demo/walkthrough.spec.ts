import { expect, test, type Page } from '@playwright/test';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sample = (name: string) => fileURLToPath(new URL(`../../../samples/${name}`, import.meta.url));
const pause = (page: Page, ms = 1800) => page.waitForTimeout(ms);

/** Silent video: show what's happening as an on-screen caption. */
async function caption(page: Page, text: string, ms = 2600) {
  await page.evaluate((t) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      el.setAttribute('aria-hidden', 'true');
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', zIndex: '9999',
        background: 'rgba(17,24,39,.92)', color: '#fff', padding: '12px 20px', borderRadius: '10px',
        font: '600 17px/1.4 system-ui, sans-serif', maxWidth: '1000px', textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,.25)',
      });
      document.body.appendChild(el);
    }
    el.textContent = t;
  }, text);
  await page.waitForTimeout(ms);
}

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('demo-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('ClientFlow walkthrough', async ({ page }) => {
  // ---- 1. Client submission ----
  await page.goto('/login');
  await caption(page, 'ClientFlow: AI-assisted client onboarding and document review. All people and documents are fictional.', 3500);
  await signIn(page, 'noah@clientflow.test');
  await caption(page, 'Noah, a new client, started his application earlier. His progress was autosaved.');
  await page.getByRole('button', { name: 'Submit application' }).click();
  await caption(page, 'Submitting too early shows every problem beside its field, with a linked summary.', 3200);

  await page.getByLabel('Email address').fill('noah.kim@example.com');
  await page.getByLabel('Date of birth').fill('1994-08-22');
  await page.getByLabel('Street address').fill('742 Evergreen Terrace');
  await page.getByLabel('City').fill('Springfield');
  await page.getByLabel('State or region').fill('OR');
  await page.getByLabel('Postal code').fill('97403');
  await page.getByLabel('Country').fill('United States');
  await caption(page, 'Documents upload straight to private storage, with progress and confirmation.');
  await page.getByLabel('Identification document', { exact: true }).setInputFiles(sample('noah_id.pdf'));
  await expect(page.getByText('✓ noah_id.pdf')).toBeVisible();
  await page.getByLabel('Proof of address', { exact: true }).setInputFiles(sample('noah_poa_slow.pdf'));
  await expect(page.getByText('✓ noah_poa_slow.pdf')).toBeVisible();
  await pause(page, 1000);
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByRole('heading', { name: 'Your application' })).toBeVisible();
  await caption(page, 'A background worker processes the documents. Noah can close the page; it updates on its own.', 3000);
  await expect(page.getByText('A member of our team is reviewing your application.')).toBeVisible({ timeout: 30_000 });
  await caption(page, 'Processing finished and checks ran. The application now waits for a reviewer.');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // ---- 2. Ops dashboard ----
  await signIn(page, 'ops@clientflow.test');
  await expect(page.getByRole('heading', { name: 'Applications' })).toBeVisible();
  await caption(page, 'The operations dashboard: what needs attention, processing health, and CRM delivery status.', 3500);
  await page.getByLabel('Status').selectOption('needs_review');
  await caption(page, 'Filter to applications that need review.');

  // ---- 3. Review a mismatch ----
  await page.getByRole('link', { name: 'Priya Patel' }).click();
  await caption(page, 'The review workspace: the original document beside the submitted and extracted values, with source quotes.', 4200);
  await page.getByRole('tab', { name: /Proof of address/ }).click();
  await caption(page, "Priya's documents match her form, so no issues were raised.", 2600);
  await page.getByRole('link', { name: '← All applications' }).click();
  await page.getByRole('link', { name: 'Maya Chen' }).click();
  const issues = page.getByRole('region', { name: /Needs attention/ });
  await expect(issues).toBeVisible();
  await caption(page, "Maya's proof of address shows a different address from her form. The check raised a blocking issue.", 3500);
  await issues.getByRole('button', { name: 'Show' }).click();
  await caption(page, '"Show" jumps to the field: submitted value, extracted value, and the source quote from the document.', 3500);
  const address = page.getByLabel('Reviewed Address');
  await address.fill('742 Evergreen Terrace, Springfield, OR 97403, United States');
  await caption(page, 'The reviewer confirms the current address and corrects it. The original extraction stays in history.', 3000);
  await address.locator('..').getByRole('button', { name: 'Save' }).click();
  await expect(issues.getByText('All issues are resolved.')).toBeVisible();
  await caption(page, 'The checks re-ran and resolved the issue automatically.');
  await page.getByRole('button', { name: 'Approve' }).click();
  await caption(page, 'Approving asks for confirmation, because it also sends the record to the CRM.', 2400);
  await page.getByRole('button', { name: 'Confirm approval' }).click();
  const crm = page.getByRole('region', { name: 'CRM delivery' });
  await expect(crm.getByText('Delivered', { exact: true })).toBeVisible({ timeout: 15_000 });
  await caption(page, 'Approved and delivered to the (mock) CRM in the background.', 2800);
  await page.locator('.timeline').scrollIntoViewIfNeeded();
  await caption(page, 'Every step is in the history: who did what, the values before and after, and each delivery attempt.', 3500);

  // ---- 4. Failure handling ----
  await page.getByRole('link', { name: '← All applications' }).click();
  await page.getByLabel('Status').selectOption('');
  await page.getByLabel('CRM delivery').selectOption('needs_attention');
  await caption(page, "Technical failures are tracked separately from an application's business status.");
  await page.getByRole('link', { name: 'Tomás Okafor' }).click();
  await expect(crm).toBeVisible();
  await caption(page, "The CRM rejected Tomás's record. The approval stands; the delivery needs attention.", 3200);
  await crm.getByRole('button', { name: 'Retry delivery' }).click();
  await expect(crm.getByText('Delivered', { exact: true })).toBeVisible({ timeout: 15_000 });
  await caption(page, 'Retrying is safe: an idempotency key means the CRM never creates a duplicate client.', 3200);

  await page.getByRole('link', { name: '← All applications' }).click();
  await page.getByLabel('CRM delivery').selectOption('delivered');
  await page.getByRole('link', { name: 'Elena Rossi' }).click();
  await page.getByText('CRM delivery attempt 2 failed, will retry').scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 120);
  await caption(page, "Elena's delivery hit a CRM outage, then a lost response. Automatic retries recovered, and the CRM replayed its earlier result.", 4500);

  await page.getByRole('link', { name: '← All applications' }).click();
  await page.getByLabel('CRM delivery').selectOption('');
  await page.getByLabel('Status').selectOption('needs_review');
  await page.getByRole('link', { name: 'Jordan Lee' }).click();
  await caption(page, "Jordan's ID couldn't be processed. The file is kept; the reviewer can retry or enter the fields by hand.", 4000);
  await caption(page, 'AI extraction is a suggestion. A person reviews it and makes the decision.', 3500);
});

test.afterEach(async ({ page }, info) => {
  await page.close();
  const video = await page.video()?.path();
  if (video && info.status === 'passed') {
    mkdirSync(new URL('../../../docs/media/', import.meta.url), { recursive: true });
    copyFileSync(video, fileURLToPath(new URL('../../../docs/media/clientflow-walkthrough.webm', import.meta.url)));
  }
});
