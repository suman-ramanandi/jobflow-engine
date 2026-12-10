import { expect, test } from '@playwright/test';
import { PASSWORD, signUp, uniqueEmail } from './helpers';

test('invites a teammate, changes their role and removes them', async ({ page, browser }) => {
  await signUp(page, 'Ada Owner');
  await page.getByRole('link', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Members' }).click();

  const email = uniqueEmail('grace');
  await page.getByLabel('Email to invite').fill(email);
  await page.getByRole('button', { name: 'Send invite' }).click();
  const link = (await page.getByTestId('invite-link').textContent())!.trim();
  await expect(page.getByText('Pending invitation')).toBeVisible();

  // The invitee, in a separate browser session.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(link);
  await expect(guest.getByText("You're invited")).toBeVisible();
  await guest.getByRole('link', { name: 'Create an account' }).click();
  await expect(guest.getByLabel('Work email')).toHaveValue(email);
  await guest.getByLabel('Your name').fill('Grace Hopper');
  await guest.getByLabel('Password').fill(PASSWORD);
  await guest.getByRole('button', { name: 'Create account' }).click();
  await guest.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(guest.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  // The same link can't be used twice.
  await guest.goto(link);
  await expect(guest.getByText(/no longer valid|not found|expired/i)).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Members' }).click();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByText('Pending invitation')).toHaveCount(0);

  const role = page.getByLabel(`Role for ${email}`);
  await expect(role).toHaveValue('DEVELOPER');
  await role.selectOption('VIEWER');
  await page.reload();
  await page.getByRole('button', { name: 'Members' }).click();
  await expect(page.getByLabel(`Role for ${email}`)).toHaveValue('VIEWER');

  await page
    .getByRole('row')
    .filter({ hasText: email })
    .getByRole('button', { name: 'Remove' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText(email)).toHaveCount(0);
  await guest.context().close();
});
