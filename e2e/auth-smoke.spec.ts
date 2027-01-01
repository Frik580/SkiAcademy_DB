import { test } from '@playwright/test';
import { expectCabinetLoaded } from './cabinet-readiness';
import { expect, loadRuntimeConfig, signInStudent } from './fixtures';

test('student signs in and sees their cabinet', async ({ page }) => {
  const { studentParticipantId } = loadRuntimeConfig();
  await expectCabinetLoaded(page, studentParticipantId, () => signInStudent(page));

  const greeting = page.getByText(/^Good (morning|afternoon|evening), E2E 👋$/);
  await expect(greeting).toBeVisible();
  await expect(page.getByRole('button', { name: 'Book Lesson' })).toBeVisible();

  const cabinetUrl = '/cabinet/home/?source=smoke#today';
  await expectCabinetLoaded(page, studentParticipantId, () => page.goto(cabinetUrl));
  await expect(greeting).toBeVisible();
  await expect(page).toHaveURL(cabinetUrl);
  await expectCabinetLoaded(page, studentParticipantId, () => page.reload());
  await expect(greeting).toBeVisible();
  await expect(page).toHaveURL(cabinetUrl);

  await expectCabinetLoaded(page, studentParticipantId, () => page.goto('/cabinet/unknown-tab/'));
  await expect(page).toHaveURL('/cabinet');
  await expect(greeting).toBeVisible();
});

test('guest can navigate the public return route and is redirected from protected routes', async ({
  page,
}) => {
  const returnUrl = '/email-verified/?lang=en#status';
  const pending = page.getByRole('heading', { name: 'Confirmation not finished' });
  await page.goto(returnUrl);
  await expect(pending).toBeVisible();
  await expect(page).toHaveURL(returnUrl);
  await page.getByRole('link', { name: 'Back to Carve Academy' }).click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(pending).toBeVisible();
  await expect(page).toHaveURL(returnUrl);
  await page.goForward();
  await expect(page).toHaveURL('/');

  for (const path of ['/cabinet/home/', '/admin', '/instructor', '/unknown-page/']) {
    await page.goto(path);
    await expect(page, path).toHaveURL('/');
  }
});
