import { expect, test, type Page } from '@playwright/test';
import { ensureFirestore } from './firestore-admin';
import { loadRuntimeConfig, signInAccount } from './fixtures';
import { waitForFunctionsEmulatorReady } from './global-setup';

/** CA-PERF-03. An image changed by an administrator reaches visitors without a release. */
const CARVE = 'https://storage.yandexcloud.net/carve/images/';
const PREPARED = `${CARVE}group.png`;
const NEW_URL = `${CARVE}e2e-new-banner.png`;
const REPLACED_AT = 'Wed, 02 Jan 2030 03:04:05 GMT';
/** Large enough: naturalWidth of a tiny image rounds to zero after the srcset density. */
const IMAGE = {
  contentType: 'image/svg+xml',
  body: '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"/>',
};

/** Stands in for the bucket; `replaced` means that the file has new content under the same URL. */
async function routeBucket(page: Page, state: { replaced: boolean }) {
  // The preview server has no image function; unprepared images must still ask for it.
  await page.route('**/api/img?**', (route) => route.fulfill(IMAGE));
  await page.route(`${CARVE}**`, (route) =>
    route.fulfill({
      ...IMAGE,
      status: route.request().resourceType() === 'fetch' ? 206 : 200,
      headers: {
        'access-control-allow-origin': '*',
        'last-modified': state.replaced ? REPLACED_AT : 'Mon, 01 Jan 2024 00:00:00 GMT',
      },
    })
  );
}

const heroImage = (page: Page) => page.locator('.ui-hero .z-0 img').first();
const shownUrl = (page: Page) =>
  heroImage(page).evaluate((image: HTMLImageElement) =>
    image.naturalWidth ? decodeURIComponent(image.currentSrc) : ''
  );

test('an administrator changes a hero image and visitors see it at once', async ({
  browser,
  page: visitor,
}, info) => {
  test.setTimeout(240_000);
  await waitForFunctionsEmulatorReady();
  const config = loadRuntimeConfig();
  const ref = ensureFirestore().doc('resort_data/config');
  const original = await ref.get();
  const bucket = { replaced: false };
  const adminContext = await browser.newContext({
    baseURL: info.project.use.baseURL,
    locale: 'en-US',
  });
  try {
    await ref.set(
      {
        slidesRandomOrder: false,
        slides: [
          {
            id: 'e2e-media',
            line1En: 'E2E',
            line1Ru: 'E2E',
            line2En: 'E2E hero media',
            line2Ru: 'E2E hero media',
            line3En: '',
            line3Ru: '',
            backgroundImage: PREPARED,
            backgroundMediaMode: 'image',
          },
        ],
      },
      { merge: true }
    );
    await routeBucket(visitor, bucket);
    await visitor.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(visitor.getByRole('heading', { name: 'E2E hero media' })).toBeVisible();
    await expect.poll(() => shownUrl(visitor)).toContain('/assets/media/group-');

    const admin = await adminContext.newPage();
    await routeBucket(admin, bucket);
    await signInAccount(admin, { email: config.adminEmail, password: config.adminPassword });
    // The signed-in home page shows the same prepared hero.
    await admin.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(admin.getByRole('button', { name: 'Sign Out' })).toBeVisible();
    await expect.poll(() => shownUrl(admin)).toContain('/assets/media/group-');

    await admin.goto('/admin?tab=product', { waitUntil: 'domcontentloaded' });
    const slider = admin.locator('#resort_slider');
    await slider.getByRole('heading').first().click();
    const url = slider.getByPlaceholder('https://images.unsplash.com/...');
    const save = async (value: string) => {
      await url.fill(value);
      await slider.getByRole('button', { name: 'Save Resort Settings' }).click();
      await expect
        .poll(async () => (await ref.get()).data()?.slides?.[0]?.backgroundImage)
        .toBe(value);
    };
    await expect(url).toHaveValue(PREPARED);
    await save(NEW_URL);
    // The open page follows the change without a reload.
    await expect
      .poll(() => shownUrl(visitor), { timeout: 20_000 })
      .toContain(`/api/img?u=${NEW_URL}`);
    await save(PREPARED);
    await expect
      .poll(() => shownUrl(visitor), { timeout: 20_000 })
      .toContain('/assets/media/group-');

    // Same URL, new content: the page notices it and keeps the new file on the next visit.
    bucket.replaced = true;
    await visitor.reload({ waitUntil: 'domcontentloaded' });
    const versioned = `${PREPARED}?v=${Date.parse(REPLACED_AT)}`;
    await expect.poll(() => shownUrl(visitor), { timeout: 20_000 }).toBe(versioned);
    const prepared: string[] = [];
    visitor.on('request', (request) => {
      if (request.url().includes('/assets/media/group-')) prepared.push(request.url());
    });
    await visitor.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => shownUrl(visitor)).toBe(versioned);
    expect(prepared).toEqual([]);
  } finally {
    await adminContext.close();
    if (original.exists) await ref.set(original.data()!);
    else await ref.delete();
  }
});
