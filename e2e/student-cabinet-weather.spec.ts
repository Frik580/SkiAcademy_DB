import { ensureFirestore } from './firestore-admin';
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { waitForCabinetTiles } from './cabinet-readiness';
import {
  loadRuntimeConfig,
  signInStudent,
  signInStudentB,
  signOutAccount,
  watchBrowserFailures,
} from './fixtures';
import { FIRESTORE_EMULATOR_HOST } from './emulator-config';
import { waitForFunctionsEmulatorReady } from './global-setup';

const requireRoot = createRequire(`${process.cwd()}/package.json`);
const requireFunctions = createRequire(`${process.cwd()}/functions/package.json`);
const { FieldValue } = requireFunctions(
  'firebase-admin/firestore'
) as typeof import('firebase-admin/firestore');
const { BookingSchema, PaymentSchema, paymentIdFromBookingId, timestampFromDate } = requireRoot(
  '@ski-academy/shared-domain'
) as typeof import('@ski-academy/shared-domain');

test('Student Cabinet weather shares data and unit preference across participants and themes', async ({
  page,
}, info) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(30_000);
  expect(process.env.GCLOUD_PROJECT).toBe('demo-ski-school-e2e');
  expect(process.env.FIRESTORE_EMULATOR_HOST).toBe(FIRESTORE_EMULATOR_HOST);

  const db = ensureFirestore();
  const resortRef = db.doc('resort_data/config');
  const originalResort = await resortRef.get();
  const runtime = loadRuntimeConfig();
  const avatars = [
    { id: runtime.studentParticipantId, width: 32, color: 'teal' },
    { id: runtime.studentChildParticipantId, width: 48, color: 'purple' },
  ].map(({ id, width, color }) => ({
    id,
    width,
    color,
    ref: db.doc(`participants/${id}`),
    url: `https://avatar.fixture/weather-${width}.svg`,
  }));
  const previousAvatars = await Promise.all(avatars.map(({ ref }) => ref.get()));
  const suffix = `${info.project.name}_w${info.workerIndex}_r${info.repeatEachIndex}_try${info.retry}`;
  const bookingId = `booking_weather_${suffix}`;
  const paymentId = paymentIdFromBookingId(bookingId as never);
  const occurrenceId = `occurrence_weather_${suffix}`;
  // account_hot uses the Functions clock, which page.clock cannot change.
  // Keep the lesson safely in the server's future and on the browser's "today".
  const mockNow = new Date();
  mockNow.setUTCDate(mockNow.getUTCDate() + 1);
  mockNow.setUTCHours(2, 0, 0, 0);
  const startsAt = timestampFromDate(new Date(mockNow.getTime() + 3 * 60 * 60 * 1000));
  const endsAt = timestampFromDate(new Date(mockNow.getTime() + 4 * 60 * 60 * 1000));
  const audit = {
    createdByCommandId: 'seed_weather',
    lastChangedByCommandId: 'seed_weather',
    correlationId: `correlation_weather_${suffix}`,
  };
  const bookingRef = db.doc(`bookings/${bookingId}`);
  const paymentRef = db.doc(`payments/${paymentId}`);
  const weatherRequests: string[] = [];
  const mockCurrentTime = Math.floor(mockNow.getTime() / 1000);
  const mockHour = Math.floor(mockCurrentTime / 3600) * 3600;
  const browserErrors: string[] = [];
  let lessonReadModel: unknown;
  page.on('pageerror', (error) => browserErrors.push(`uncaught: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text());
  });
  page.on('response', async (response) => {
    if (
      response.url().endsWith('/queryLessonBookingReadModels') &&
      response.request().postDataJSON()?.data?.scope === 'account_hot'
    ) {
      lessonReadModel = await response.json().catch(() => null);
    }
  });

  try {
    await resortRef.set(
      {
        nameEn: 'E2E Alpine Resort',
        nameRu: 'E2E Горный курорт',
        latitude: 43.1281,
        longitude: 77.0808,
      },
      { merge: true }
    );
    await bookingRef.create(
      BookingSchema.parse({
        bookingId,
        paymentId,
        payerAccountId: runtime.studentUid,
        attribution: {
          bookingOrigin: 'account',
          bookedBy: { kind: 'account', accountId: runtime.studentUid },
        },
        party: { kind: 'individual', participantIds: [runtime.studentParticipantId] },
        occurrence: {
          occurrenceId,
          instructorId: runtime.instructorId,
          interval: { startsAt, endsAt },
          timeZone: 'Asia/Almaty',
          scheduleRevision: 1,
          serviceParty: { participantIds: [runtime.studentParticipantId], frozenAt: endsAt },
        },
        lifecycle: { status: 'confirmed' },
        revision: 1,
        createdAt: startsAt,
        updatedAt: startsAt,
        audit,
      })
    );
    await paymentRef.create(
      PaymentSchema.parse({
        paymentId,
        subjectType: 'booking',
        subjectId: bookingId,
        currency: 'KZT',
        originalPrice: 10000,
        price: 10000,
        paidAmount: 10000,
        refundedAmount: 0,
        retainedAmount: 10000,
        settledAmount: 10000,
        writtenOffAmount: 0,
        outstandingAmount: 0,
        paymentStatus: 'paid',
        payerAccountId: runtime.studentUid,
        incrementalRequirements: [],
        revision: 1,
        eventRevision: 1,
        createdAt: startsAt,
        updatedAt: startsAt,
      })
    );

    const healthy = watchBrowserFailures(page);
    for (const { ref, url, width, color } of avatars) {
      await page.route(url, (route) =>
        route.fulfill({
          contentType: 'image/svg+xml',
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}"><rect width="100%" height="100%" fill="${color}"/></svg>`,
        })
      );
      await ref.update({ avatarUrl: url });
    }
    await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
    await page.route('https://api.open-meteo.com/v1/forecast**', async (route) => {
      weatherRequests.push(route.request().url());
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          current: {
            time: mockCurrentTime,
            temperature_2m: -4,
            apparent_temperature: -6,
            weather_code: 0,
            wind_speed_10m: 12,
            wind_gusts_10m: 17,
          },
          hourly: {
            time: [mockHour],
            snow_depth: [0.82],
            visibility: [12000],
          },
        }),
      });
    });
    await page.addInitScript(() => {
      localStorage.setItem('alpine_glide_lang', 'en');
      if (localStorage.getItem('carve_temperature_unit') === null) {
        localStorage.setItem('carve_temperature_unit', 'celsius');
      }
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await waitForFunctionsEmulatorReady();
    // Only replace Date; Firebase and React still need real timers/animation frames.
    await page.clock.setFixedTime(mockNow);
    await signInStudent(page, runtime);
    await expect(page).toHaveURL(/\/cabinet$/);
    await waitForCabinetTiles(page);
    await expect
      .poll(() => lessonReadModel, { timeout: 30_000, message: 'Seeded lesson in account_hot' })
      .toMatchObject({
        result: { items: expect.arrayContaining([expect.objectContaining({ bookingId })]) },
      });
    await expect(page.getByTestId('student-dashboard-grid')).toBeVisible();

    const tile = page.locator('[data-dashboard-tile="weather"]');
    await expect(tile).toBeVisible();
    // The redesigned left column places weather below the initial viewport.
    // AnimatedNumber starts only when IntersectionObserver sees the values.
    await tile.scrollIntoViewIfNeeded();
    await expect(tile).toContainText('Clear');
    await expect(tile).toContainText('82 cm');
    await expect(tile).toContainText('12 km/h');
    await expect(tile).toContainText('Excellent');
    await expect(tile.getByTestId('weather-temperature')).toHaveText('-4°C');
    const resortName = tile.locator('[data-weather-resort-name]');
    await expect(resortName).toHaveText('E2E Alpine Resort');
    await expect.poll(() => weatherRequests.length).toBe(1);

    const participantSwitcher = page
      .getByRole('navigation', { name: 'Navigation menu' })
      .getByTestId('navbar-participant-switcher')
      .filter({ visible: true });
    const selectParticipant = (participantId: string) =>
      participantSwitcher.locator(`[data-participant-id="${participantId}"]`);
    const expectAvatars = async () => {
      for (const { id, url, width } of avatars) {
        const image = selectParticipant(id).locator('img');
        await expect(image).toBeVisible();
        await expect(image).toHaveAttribute('src', url);
        await expect
          .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
          .toBe(width);
      }
    };
    await expectAvatars();
    await expect(selectParticipant(runtime.studentParticipantId)).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await selectParticipant(runtime.studentChildParticipantId).click();
    await waitForCabinetTiles(page);
    await expect(selectParticipant(runtime.studentChildParticipantId)).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(tile).toBeVisible();
    await expect(resortName).toHaveText('E2E Alpine Resort');
    await expect(tile).toContainText('82 cm');
    await selectParticipant(runtime.studentParticipantId).click();
    await waitForCabinetTiles(page);
    await expect(selectParticipant(runtime.studentParticipantId)).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(tile.getByTestId('weather-temperature')).toHaveText('-4°C');
    expect(weatherRequests).toHaveLength(1);

    const cabinetUnitButton = tile.getByRole('button', {
      name: /Switch temperature to Fahrenheit/,
    });
    await cabinetUnitButton.focus();
    await expect(cabinetUnitButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tile.getByRole('button', { name: /Switch temperature to Celsius/ })).toHaveText(
      '25°F'
    );
    expect(weatherRequests).toHaveLength(1);
    const languageSwitcher = page.getByRole('group', { name: /Switch language|Сменить язык/ });
    await languageSwitcher.getByRole('button', { name: 'RU', exact: true }).click();
    await expect(resortName).toHaveText('E2E Горный курорт');
    await expect(tile).toContainText('Ясно');
    await expect(tile.getByTestId('weather-temperature')).toHaveText('25°F');
    await languageSwitcher.getByRole('button', { name: 'EN', exact: true }).click();
    await expect(resortName).toHaveText('E2E Alpine Resort');
    await expect(tile).toContainText('Clear');
    expect(weatherRequests).toHaveLength(1);

    for (const [name, width, height, dark] of [
      ['desktop-light', 1440, 1000, false],
      ['mobile-light', 390, 844, false],
      ['desktop-dark', 1440, 1000, true],
      ['mobile-dark', 390, 844, true],
      ['narrow-light', 320, 844, false],
      ['narrow-dark', 320, 844, true],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expectAvatars();
      await page.evaluate(
        (isDark) => document.documentElement.classList.toggle('dark', isDark),
        dark
      );
      await tile.scrollIntoViewIfNeeded();
      expect(await tile.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true
      );
      const button = tile.getByRole('button', { name: /Switch temperature to Celsius/ });
      const buttonBox = await button.boundingBox();
      expect(buttonBox?.width).toBeGreaterThanOrEqual(44);
      expect(buttonBox?.height).toBeGreaterThanOrEqual(44);
      expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(height - 56);
      const screenshotPath = info.outputPath(`${name}.png`);
      await tile.screenshot({ path: screenshotPath });
      await info.attach(name, { path: screenshotPath, contentType: 'image/png' });
    }

    expect(await page.evaluate(() => localStorage.getItem('carve_temperature_unit'))).toBe(
      'fahrenheit'
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForCabinetTiles(page);
    await expect(tile).toBeVisible();
    await tile.scrollIntoViewIfNeeded();
    await expect(tile.getByTestId('weather-temperature')).toHaveText('25°F');
    await expect.poll(() => weatherRequests.length).toBe(2);

    // Sign Out is in the desktop navbar; the viewport loop ends at 320px.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signOutAccount(page);
    lessonReadModel = undefined;
    await signInStudentB(page, runtime);
    await expect(page).toHaveURL(/\/cabinet$/);
    await waitForCabinetTiles(page);
    await expect
      .poll(() => lessonReadModel, { timeout: 30_000, message: 'Second account data loaded' })
      .toMatchObject({ result: { scope: 'account_hot' } });
    await expect(page.getByTestId('student-dashboard-grid')).toBeVisible();
    await expect(page.locator('[data-dashboard-tile="weather"]')).toHaveCount(0);
    healthy();
  } catch (error) {
    await info.attach('weather-failure-context', {
      contentType: 'application/json',
      body: JSON.stringify({
        url: page.url(),
        mockNow: mockNow.toISOString(),
        startsAt,
        endsAt,
        browserErrors,
        lessonReadModel,
        weatherRequests,
        layout: (await db.doc('settings/student_dashboard_layout').get()).data() ?? 'default',
        page: await page.evaluate(() => ({
          now: new Date().toISOString(),
          dark: document.documentElement.classList.contains('dark'),
          unit: localStorage.getItem('carve_temperature_unit'),
          tiles: Array.from(document.querySelectorAll('[data-dashboard-tile]'), (tile) =>
            tile.getAttribute('data-dashboard-tile')
          ),
          selectedParticipants: Array.from(
            document.querySelectorAll('[data-participant-id][aria-pressed="true"]'),
            (participant) => participant.getAttribute('data-participant-id')
          ),
          text: document.querySelector('main')?.innerText,
        })),
      }),
    });
    throw error;
  } finally {
    if (originalResort.exists) await resortRef.set(originalResort.data()!);
    else await resortRef.delete();
    await Promise.all([
      bookingRef.delete(),
      paymentRef.delete(),
      ...previousAvatars.map((participant) =>
        participant.ref.update({ avatarUrl: participant.get('avatarUrl') ?? FieldValue.delete() })
      ),
    ]);
  }
});
