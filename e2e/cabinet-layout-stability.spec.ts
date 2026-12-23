import { createRequire } from 'node:module';
import { test, expect, type Page } from '@playwright/test';
import { loadRuntimeConfig, signInAccount } from './fixtures';
import { ensureFirestore, seedE2ECourse } from './firestore-admin';

const { BookingSchema, timestampFromDate } = createRequire(
  new URL('../functions/package.json', import.meta.url)
)('@ski-academy/shared-domain');

const LAYOUT_SHIFT_LIMIT = 0.1;
const SCREEN = { width: 1440, height: 900 };
const at = (iso: string) => timestampFromDate(new Date(iso));
const pad = (index: number) => String(index).padStart(2, '0');

/** Read-only finance answers: enough rows to fill the sections the way a working school does. */
function financeAnswer(input: { scope: string; period?: string; localDate?: string }) {
  const time = at('2026-01-15T09:00:00Z');
  if (input.scope === 'admin_financial_overview') {
    return {
      currency: 'KZT',
      period: input.period,
      localDate: input.localDate,
      timeZone: 'Asia/Almaty',
      window: { startsAt: time, endsAt: time },
      settledRevenueKzt: 1_250_000,
      refundedKzt: 50_000,
      netSettledKzt: 1_200_000,
      truncated: false,
    };
  }
  if (input.scope === 'admin_guest_funds') {
    return {
      filter: 'all',
      hasMore: false,
      items: Array.from({ length: 6 }, (_, index) => ({
        rowId: `row_${index}`,
        origin: 'guest',
        linkState: 'unlinked',
        guestDisplayName: `Guest ${index}`,
        paymentId: `payment_layout_${index}`,
        paymentStatus: 'paid',
        currency: 'KZT',
        price: 25_000,
        paidAmount: 25_000,
        outstandingAmount: 0,
        service: {
          subjectKind: 'booking',
          bookingId: `booking_layout_${index}`,
          startsAt: time,
          timeZone: 'Asia/Almaty',
        },
        updatedAt: time,
      })),
    };
  }
  return {
    currency: 'KZT',
    hasMore: false,
    events: Array.from({ length: 20 }, (_, index) => ({
      eventId: `event_${index}`,
      eventKind: 'payment_settled',
      sourceKind: 'manual',
      direction: 'in',
      amount: 25_000,
      occurredAt: time,
      recordedAt: time,
    })),
  };
}

/** Callables answer one after another, as cold services do: nothing arrives in the same frame. */
async function slowCallables(page: Page): Promise<void> {
  let position = 0;
  await page.route(/:5001\/.+\/query\w+$/, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const wait = new Promise((done) => setTimeout(done, 300 + (position++ % 8) * 250));
    if (request.url().endsWith('/queryAdminFinanceReadModels')) {
      const { data } = request.postDataJSON();
      await wait;
      return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': '*' },
        json: { result: { scope: data.scope, item: financeAnswer(data) } },
      });
    }
    const response = await route.fetch().catch(() => undefined);
    await wait;
    if (response) await route.fulfill({ response }).catch(() => undefined);
  });
}

type Shift = { value: number; at: number; nodes: string[] };

async function recordShifts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const shifts: unknown[] = [];
    Object.assign(window, { __layoutShifts: shifts });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
        sources: { node?: Element; previousRect: DOMRect; currentRect: DOMRect }[];
      })[]) {
        if (entry.hadRecentInput) continue;
        shifts.push({
          value: entry.value,
          at: entry.startTime,
          nodes: entry.sources.map(
            ({ node, previousRect: from, currentRect: to }) =>
              `${node?.id || String(node?.className ?? node?.nodeName).slice(0, 40)} ${from.y | 0}+${from.height | 0}→${to.y | 0}+${to.height | 0}`
          ),
        });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
}

/** The published definition: the worst window of at most 5 s without a pause of 1 s. */
async function cumulativeShift(page: Page): Promise<{ score: number; shifts: Shift[] }> {
  const shifts = await page.evaluate(
    () => (window as unknown as { __layoutShifts: Shift[] }).__layoutShifts
  );
  let score = 0;
  let current = 0;
  let first = -Infinity;
  let last = -Infinity;
  for (const shift of shifts) {
    if (shift.at - last < 1_000 && shift.at - first < 5_000) current += shift.value;
    else {
      current = shift.value;
      first = shift.at;
    }
    last = shift.at;
    score = Math.max(score, current);
  }
  return { score, shifts };
}

async function expectStable(page: Page, path: string, ready: () => Promise<void>): Promise<void> {
  // The first visit has no memory of the page; the second one is the usual working day.
  for (const visit of ['first visit', 'repeated visit']) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await ready();
    await page.waitForTimeout(2_500);
    const { score, shifts } = await cumulativeShift(page);
    const details = shifts
      .filter(({ value }) => value > 0.005)
      .map(
        ({ value, at: time, nodes }) => `${time | 0} ms ${value.toFixed(3)} ${nodes.join(' | ')}`
      );
    console.log(`${path} ${visit}: CLS ${score.toFixed(3)}\n${details.join('\n')}`);
    expect
      .soft(score, `${path}, ${visit}\n${details.join('\n')}`)
      .toBeLessThanOrEqual(LAYOUT_SHIFT_LIMIT);
  }
}

test.use({ viewport: SCREEN });

test('admin finance keeps its layout while the sections load', async ({ page }) => {
  test.setTimeout(150_000);
  const config = loadRuntimeConfig();
  await recordShifts(page);
  await signInAccount(page, { email: config.adminEmail, password: config.adminPassword });
  await slowCallables(page);
  await expectStable(page, '/admin?tab=finance', async () => {
    await expect(page.getByText('Guest 5')).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('#canonical_school_movement tbody tr')).toHaveCount(20);
    await expect(page.getByText(/1.200.000/).first()).toBeVisible();
  });
});

test('instructor workspace keeps its layout while the sections load', async ({ page }) => {
  test.setTimeout(150_000);
  const config = loadRuntimeConfig();
  const firestore = ensureFirestore();
  const created = at('2026-01-01T00:00:00Z');
  for (let index = 0; index < 6; index += 1) {
    const id = `layout_booking_${index}`;
    const startsAt = new Date(Date.now() + (index + 40) * 86_400_000);
    await firestore.doc(`bookings/${id}`).set(
      BookingSchema.parse({
        bookingId: id,
        attribution: {
          bookingOrigin: 'admin',
          bookedBy: { kind: 'account', accountId: 'layout_admin' },
        },
        party: { kind: 'individual', participantIds: [config.studentParticipantId] },
        occurrence: {
          occurrenceId: `occ_${id}`,
          instructorId: config.workspaceInstructorId,
          interval: {
            startsAt: timestampFromDate(startsAt),
            endsAt: timestampFromDate(new Date(startsAt.getTime() + 3_600_000)),
          },
          timeZone: 'Asia/Almaty',
          scheduleRevision: 1,
          serviceParty: { frozenAt: created, participantIds: [config.studentParticipantId] },
        },
        lifecycle: { status: 'confirmed' },
        paymentId: `payment_${id}`,
        revision: 1,
        createdAt: created,
        updatedAt: created,
        audit: {
          createdByCommandId: 'seed_layout',
          lastChangedByCommandId: 'seed_layout',
          correlationId: 'layout_browser',
        },
      })
    );
    if (index < 3) {
      await seedE2ECourse({
        courseId: `course_layout_${pad(index)}`,
        title: `Layout course ${index}`,
        instructorId: config.workspaceInstructorId,
        dayOffset: 200 + index * 7,
      });
    }
  }
  await recordShifts(page);
  await signInAccount(page, {
    email: config.instructorEmail,
    password: config.instructorPassword,
    expectedPath: '/instructor',
  });
  await slowCallables(page);
  await expectStable(page, '/instructor', async () => {
    await expect(page.getByRole('button', { name: /Layout course 2/ })).toBeVisible({
      timeout: 45_000,
    });
    await expect(page.getByRole('heading', { name: config.workspaceInstructorName })).toBeVisible();
  });
});
