import { createRequire } from 'node:module';
import { test } from '@playwright/test';
import { expect, loadRuntimeConfig, signInAccount, watchBrowserFailures } from './fixtures';
import { waitForFunctionsEmulatorReady } from './global-setup';
import { ensureFirestore } from './firestore-admin';

const requireFunctions = createRequire(new URL('../functions/package.json', import.meta.url));
const { BookingIdSchema, BookingSchema, PaymentSchema, paymentIdFromBookingId, timestampFromDate } =
  requireFunctions('@ski-academy/shared-domain') as typeof import('@ski-academy/shared-domain');

const FINISHED_LESSONS = 30;

function finishedLesson(index: number, participantId: string, instructorId: string) {
  const bookingId = BookingIdSchema.parse(`booking_e2e_totals_${String(index).padStart(2, '0')}`);
  const at = timestampFromDate(new Date(Date.UTC(2026, 0, 2, index)));
  const startsAt = { ...at, seconds: at.seconds - 3_600 };
  const booking = BookingSchema.parse({
    bookingId,
    attribution: { bookingOrigin: 'admin', bookedBy: { kind: 'account', accountId: 'e2e_totals' } },
    party: { kind: 'individual', participantIds: [participantId] },
    occurrence: {
      occurrenceId: `occ_${bookingId}`,
      instructorId,
      interval: { startsAt, endsAt: at },
      timeZone: 'Asia/Almaty',
      scheduleRevision: 1,
      serviceParty: { frozenAt: at, participantIds: [participantId] },
    },
    lifecycle:
      index % 10 === 0
        ? { status: 'no_show', noShowAt: at }
        : { status: 'completed', completedAt: at },
    paymentId: paymentIdFromBookingId(bookingId),
    revision: 1,
    createdAt: startsAt,
    updatedAt: at,
    audit: {
      createdByCommandId: 'seed_totals',
      lastChangedByCommandId: 'seed_totals',
      correlationId: 'e2e_totals',
    },
  });
  const payment = PaymentSchema.parse({
    paymentId: booking.paymentId,
    subjectType: 'booking',
    subjectId: bookingId,
    currency: 'KZT',
    originalPrice: 10_000,
    price: 10_000,
    paidAmount: 10_000,
    retainedAmount: 10_000,
    settledAmount: 10_000,
    refundedAmount: 0,
    writtenOffAmount: 0,
    outstandingAmount: 0,
    paymentStatus: 'paid',
    incrementalRequirements: [],
    revision: 1,
    eventRevision: 1,
    createdAt: startsAt,
    updatedAt: at,
  });
  return { booking, payment };
}

test('admin opens Operations with server totals and reads the lesson history on demand', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const config = loadRuntimeConfig();
  await waitForFunctionsEmulatorReady();
  const firestore = ensureFirestore();
  const lessons = Array.from({ length: FINISHED_LESSONS }, (_, index) =>
    finishedLesson(index, config.studentParticipantId, config.workspaceInstructorId)
  );
  const seed = firestore.batch();
  for (const { booking, payment } of lessons) {
    seed.set(firestore.doc(`bookings/${booking.bookingId}`), booking);
    seed.set(firestore.doc(`payments/${payment.paymentId}`), payment);
  }
  await seed.commit();

  try {
    // Other files leave lessons in the same emulator, so the expectation is counted here.
    const statuses = (await firestore.collection('bookings').get()).docs.map((document) =>
      document.get('lifecycle.status')
    );
    const completed = statuses.filter((status) => status === 'completed').length;
    const noShow = statuses.filter((status) => status === 'no_show').length;
    expect(completed + noShow).toBeGreaterThanOrEqual(FINISHED_LESSONS);

    const assertNoBrowserFailures = watchBrowserFailures(page);
    await page.addInitScript(() => localStorage.setItem('alpine_glide_lang', 'en'));
    const scopes: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/queryLessonBookingReadModels')) {
        scopes.push(request.postDataJSON()?.data?.scope);
      }
    });
    const historyReads = () => scopes.filter((scope) => scope === 'admin_history').length;

    await signInAccount(page, { email: config.adminEmail, password: config.adminPassword });
    await page.goto('/admin?tab=operations&trainingScope=history&trainingKind=lesson', {
      waitUntil: 'domcontentloaded',
    });
    const tile = page.getByText('Completed Lessons', { exact: true }).locator('..');
    await expect(tile).toContainText(`${noShow} No-show`, { timeout: 60_000 });
    await expect(tile.locator('.type-metric')).toHaveText(String(completed));
    expect(historyReads()).toBe(0);

    const records = page.locator('#canonical_training_records');
    await records.getByRole('heading').first().click();
    const loadMore = records.getByRole('button', { name: 'Load more', exact: true });
    await expect(loadMore).toBeVisible({ timeout: 60_000 });
    expect(historyReads()).toBe(1);
    await loadMore.click();
    await expect.poll(historyReads).toBe(2);
    assertNoBrowserFailures();
  } finally {
    const cleanup = firestore.batch();
    for (const { booking, payment } of lessons) {
      cleanup.delete(firestore.doc(`bookings/${booking.bookingId}`));
      cleanup.delete(firestore.doc(`payments/${payment.paymentId}`));
    }
    await cleanup.commit();
  }
});
