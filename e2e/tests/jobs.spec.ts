import { expect, test, type Page } from '@playwright/test';
import { createApplication, signUp, submitJob } from './helpers';

// One account for the whole file: sign-ups are rate limited.
test.describe.configure({ mode: 'serial' });

let page: Page;
let apiKey: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await signUp(page);
  ({ apiKey } = await createApplication(page, 'Storefront'));
});
test.afterAll(() => page.close());

test('lists the new application with its queue and key', async () => {
  await page.getByRole('link', { name: 'Applications' }).first().click();
  await expect(page.getByRole('link', { name: 'Storefront' })).toBeVisible();
  await page.getByRole('link', { name: 'Storefront' }).click();
  await expect(page.getByRole('link', { name: 'default' })).toBeVisible();
  await expect(page.getByText(/jf_[0-9a-f]+_…/)).toBeVisible();
});

test('follows a submitted job until it completes', async () => {
  const id = await submitJob(page.request, apiKey, {
    name: 'send-welcome-email',
    payload: { email: 'grace@example.com', name: 'Grace' },
  });
  await page.goto(`/jobs/${id}`);
  await expect(page.getByRole('heading', { name: 'send-welcome-email' })).toBeVisible();
  // Workers pick up a new queue on their next refresh (10 s by default).
  await expect(page.getByText('completed').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('job.completed')).toBeVisible();

  await page.getByRole('link', { name: 'Jobs' }).first().click();
  await expect(page.getByRole('link', { name: 'send-welcome-email' }).first()).toBeVisible();
});

test('sends a permanently failing job to the dead letter queue and retries it', async () => {
  const id = await submitJob(page.request, apiKey, {
    name: 'send-welcome-email',
    payload: { email: 'not-an-email' },
  });
  await page.goto('/dead-letter');
  const row = page.getByRole('row').filter({ has: page.locator(`a[href="/jobs/${id}"]`) });
  await expect(row).toBeVisible();
  await expect(row).toContainText('1/');

  await row.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Requeued send-welcome-email')).toBeVisible();

  // The handler still rejects the payload, so it fails again: two recorded attempts,
  // and back in the dead letter queue.
  await page.goto(`/jobs/${id}`);
  const attempts = page.locator('section', {
    has: page.getByRole('heading', { name: 'Attempts', exact: true }),
  });
  await expect(attempts.locator('tbody tr')).toHaveCount(2);
  await expect(page.getByText('Invalid email address').first()).toBeVisible();
  await expect(page.getByText('dead letter', { exact: true })).toBeVisible();
});

test('shows the worker that ran the jobs', async () => {
  await page.getByRole('link', { name: 'Workers' }).first().click();
  await expect(page.getByRole('heading', { name: 'Workers' })).toBeVisible();
  const worker = page.getByRole('row').filter({ hasText: 'online' }).first();
  await expect(worker).toBeVisible();
  await worker.getByRole('link').first().click();
  await expect(page.getByText('Recent attempts')).toBeVisible();
});
