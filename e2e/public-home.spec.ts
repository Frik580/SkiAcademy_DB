import { test, type Locator, type Page, type Request } from '@playwright/test';
import { E2E_LIVE_APP_URL } from './emulator-config';
import { ensureFirestore, hasCourseEnrollment, seedE2ECourse } from './firestore-admin';
import {
  expect,
  isolatedCourseId,
  loadRuntimeConfig,
  signInStudent,
  signOutAccount,
  watchBrowserFailures,
} from './fixtures';
import { waitForFunctionsEmulatorReady } from './global-setup';

/** CA-PERF-02. The live server runs with the projection on, the preview build with it off. */
test.use({ baseURL: E2E_LIVE_APP_URL });

const REPLACED_CALLABLES = [
  'queryCourseCatalogReadModels',
  'queryScopedClientDocuments',
  'queryInstructorReviewReadModels',
];
const HOME = 'public_read_models/home';

function countCallables(page: Page): Record<string, number> {
  const counts = Object.fromEntries(REPLACED_CALLABLES.map((name) => [name, 0]));
  page.on('request', (request) => {
    const name = new URL(request.url()).pathname.split('/').at(-1)!;
    if (request.method() === 'POST' && name in counts) counts[name]! += 1;
  });
  return counts;
}

const none = Object.fromEntries(REPLACED_CALLABLES.map((name) => [name, 0]));

async function projectedCourse(courseId: string): Promise<Record<string, unknown> | undefined> {
  const home = await ensureFirestore().doc(HOME).get();
  return (home.data()?.courses as Record<string, unknown>[] | undefined)?.find(
    (course) => course.courseId === courseId
  );
}

const cardOf = (page: Page, title: string): Locator =>
  page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) });

test.describe('guest public home projection', () => {
  let courseId: string;
  let title: string;

  test.beforeEach(async ({ page: _page }, testInfo) => {
    test.setTimeout(150_000);
    const config = loadRuntimeConfig();
    courseId = `${isolatedCourseId('enrollment', testInfo)}_ph_${Date.now().toString(36)}`;
    title = `E2E Public Home ${courseId}`;
    await waitForFunctionsEmulatorReady();
    await seedE2ECourse({
      courseId,
      title,
      instructorId: config.instructorId,
      discipline: 'ski',
      dayOffset: 20,
    });
    await ensureFirestore().doc(`course_catalog_content/${courseId}`).update({
      bgImageUrl: '/api/img',
      shortDescription: 'Projection card text',
      detailedDescription: 'Projection details text',
    });
    await expect
      .poll(async () => (await projectedCourse(courseId))?.shortDescription, { timeout: 60_000 })
      .toBe('Projection card text');
  });

  test.afterEach(async () => {
    const db = ensureFirestore();
    await db.recursiveDelete(db.doc(`courses/${courseId}`));
    await db.doc(`course_catalog_content/${courseId}`).delete();
  });

  test('loads, updates and hides cards without the three callables', async ({ page, browser }) => {
    const db = ensureFirestore();
    const healthy = watchBrowserFailures(page);
    const calls = countCallables(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const card = cardOf(page, title);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Projection card text');
    await expect(card.getByRole('button', { name: 'Enroll', exact: true })).toBeEnabled();
    await expect(
      page.locator('#coaches-grid').getByText(loadRuntimeConfig().instructorName).first()
    ).toBeVisible();

    // UI parity with the callable path of the release default (C10).
    const old = await browser.newPage({
      baseURL: 'http://127.0.0.1:' + (process.env.CARVE_E2E_PREVIEW_PORT ?? 5173),
      locale: 'en-US',
    });
    const oldCalls = countCallables(old);
    await old.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(
      cardOf(old, title).getByRole('button', { name: 'Enroll', exact: true })
    ).toBeEnabled();
    expect(await card.innerText()).toBe(await cardOf(old, title).innerText());
    expect(oldCalls.queryCourseCatalogReadModels).toBeGreaterThan(0);
    await old.close();

    // Details are one more public document, still without a callable.
    await card.getByRole('button', { name: /details/i }).click();
    const details = page.getByRole('dialog', { name: title });
    await expect(details).toContainText('Projection details text');
    await page.keyboard.press('Escape');
    if (await details.isVisible()) await details.getByRole('button').first().click();

    // Seats reach the open page.
    await db.doc(`courses/${courseId}`).update({
      'capacity.availableSeats': 0,
      revision: 2,
    });
    await expect(card.getByRole('button', { name: 'Enroll', exact: true })).toHaveCount(0, {
      timeout: 30_000,
    });

    // The cached card is on screen before the server answer.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(card).toBeVisible();

    await db.doc(`course_catalog_content/${courseId}`).update({ isHidden: true });
    await expect(card).toHaveCount(0, { timeout: 30_000 });
    expect((await db.doc(`${HOME}/course_details/${courseId}`).get()).exists).toBe(false);
    expect(calls).toEqual(none);
    healthy();
  });

  test('refuses the last seat clearly and refreshes the card', async ({ page }, testInfo) => {
    const db = ensureFirestore();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const card = cardOf(page, title);
    await card.getByRole('button', { name: 'Enroll', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Course Enrollment' });
    await modal.getByPlaceholder('e.g. Alex Carter').fill('Last Seat Guest');
    await modal.getByPlaceholder('+1 (555) 000-0000').fill('+7 701 765 43 21');
    // Another guest takes the last seat between the click and the server transaction.
    await page.route('**/executeGuestCanonicalCommand', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await db.doc(`courses/${courseId}`).update({
        'capacity.availableSeats': 0,
        revision: 2,
      });
      // The emulator adds no client address, and the real admission guard needs one.
      await route.continue({
        headers: {
          ...route.request().headers(),
          'x-forwarded-for': `2001:db8:8:1::${testInfo.retry + 1}`,
        },
      });
    });
    await modal.getByRole('button', { name: 'Send request', exact: true }).click();
    await expect(modal.getByRole('alert').first()).toContainText('not enough free seats');
    await expect(card.getByRole('button', { name: 'Enroll', exact: true })).toHaveCount(0, {
      timeout: 30_000,
    });
    const enrollments = await db
      .collection('course_enrollments')
      .where('courseId', '==', courseId)
      .get();
    expect(enrollments.size).toBe(0);
  });

  test('hands the catalogue over on sign-in and sign-out', async ({ page }) => {
    test.setTimeout(240_000);
    const config = loadRuntimeConfig();
    const healthy = watchBrowserFailures(page);
    const calls = countCallables(page);
    const pending = new Set<Request>();
    page.on('request', (request) => {
      if (request.url().includes(':5001/')) pending.add(request);
    });
    page.on('requestfinished', (request) => pending.delete(request));
    page.on('requestfailed', (request) => pending.delete(request));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(cardOf(page, title)).toBeVisible();
    expect(calls).toEqual(none);
    await signInStudent(page);
    await expect.poll(() => calls.queryCourseCatalogReadModels).toBeGreaterThan(0);
    expect(await hasCourseEnrollment(config.studentParticipantId, courseId)).toBe(false);
    // A dozen cold emulator workers stall Firestore too, which is not the case under test.
    await expect.poll(() => pending.size, { timeout: 120_000 }).toBe(0);
    await signOutAccount(page);
    await page.waitForURL((url) => url.pathname === '/');
    await expect(
      cardOf(page, title).getByRole('button', { name: 'Enroll', exact: true })
    ).toBeEnabled();
    const settled = { ...calls };
    await renameCourse(courseId);
    await expect(cardOf(page, `${title} v2`)).toBeVisible({ timeout: 30_000 });
    expect(calls).toEqual(settled);
    healthy();
  });

  test('uses the callables once the projection is switched off', async ({ page }) => {
    const db = ensureFirestore();
    const state = db.doc('public_read_model_state/home');
    const calls = countCallables(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(cardOf(page, title)).toBeVisible();
    expect(calls).toEqual(none);
    try {
      await state.update({ enabled: false });
      await db.recursiveDelete(db.doc(HOME));
      await expect.poll(() => calls.queryCourseCatalogReadModels).toBe(1);
      await expect(
        cardOf(page, title).getByRole('button', { name: 'Enroll', exact: true })
      ).toBeEnabled();
      await expect(
        page.locator('#coaches-grid').getByText(loadRuntimeConfig().instructorName).first()
      ).toBeVisible();
      // The same callables serve a fresh page load.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(
        cardOf(page, title).getByRole('button', { name: 'Enroll', exact: true })
      ).toBeEnabled();
      expect(calls.queryCourseCatalogReadModels).toBe(2);
    } finally {
      await state.delete();
      await renameCourse(courseId);
      await expect
        .poll(async () => Boolean(await projectedCourse(courseId)), { timeout: 60_000 })
        .toBe(true);
    }
    // Back on the projection without a new client release.
    const before = { ...calls };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(cardOf(page, `${title} v2`)).toBeVisible();
    expect(calls).toEqual(before);
  });
});

/** A direct catalogue edit: a new title and revision, as the admin commands write them. */
async function renameCourse(courseId: string): Promise<void> {
  const course = ensureFirestore().doc(`courses/${courseId}`);
  const current = (await course.get()).data()!;
  await course.update({ title: `${current.title} v2`, revision: (current.revision as number) + 1 });
}
