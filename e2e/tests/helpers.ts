import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export const PASSWORD = 'correct-horse-battery';

export function uniqueEmail(label: string): string {
  return `${label}-${randomUUID().slice(0, 8)}@example.com`;
}

/** Registers through the UI. The new account owns a fresh organization. */
export async function signUp(page: Page, name = 'Ada Lovelace', email = uniqueEmail('owner')) {
  await page.goto('/register');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Applications' })).toBeVisible();
  return { name, email };
}

/** Creates an application with a "default" queue and returns a fresh API key for it. */
export async function createApplication(page: Page, name: string) {
  await page.getByRole('link', { name: 'Applications' }).first().click();
  await page.getByRole('button', { name: 'New application' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const applicationId = page.url().split('/applications/')[1];

  await page.getByRole('button', { name: 'Add queue' }).click();
  await page.locator('#q-name').fill('default');
  await page.getByRole('button', { name: 'Create queue' }).click();
  await expect(page.getByRole('link', { name: 'default' })).toBeVisible();

  await page.getByLabel('Key name').fill('e2e');
  await page.getByRole('button', { name: 'Generate key' }).click();
  await expect(page.getByText("Copy this key now. It won't be shown again.")).toBeVisible();
  const apiKey = (await page.locator('code', { hasText: /^jf_/ }).first().textContent())!.trim();
  await page.getByRole('button', { name: 'Done' }).click();
  return { applicationId, apiKey };
}

export async function submitJob(
  request: APIRequestContext,
  apiKey: string,
  job: { name: string; payload: unknown; options?: Record<string, unknown> },
): Promise<string> {
  const res = await request.post('/api/v1/jobs', {
    headers: { authorization: `Bearer ${apiKey}` },
    data: { queue: 'default', ...job },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).data.id as string;
}
