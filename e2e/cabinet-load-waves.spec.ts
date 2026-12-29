import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { waitForCabinetReady } from './cabinet-readiness';
import { ensureFirestore } from './firestore-admin';
import { loadRuntimeConfig, signInAccount, signOutAccount } from './fixtures';
import { createAuthUser, seedStudentAccount } from './global-setup';

const {
  BookingSchema,
  PaymentSchema,
  paymentIdFromBookingId,
  selfParticipantIdFromAccountId,
  timestampFromDate,
} = createRequire(new URL('../functions/package.json', import.meta.url))(
  '@ski-academy/shared-domain'
);

/** The stages of one Production request measured for CA-PERF-06, rounded. */
const AUTH_MS = 350;
const FIRESTORE_MS = 230;
const CALLABLE_MS = 1_400;
/** Only prints the numbers: used to measure a build without the changes of CA-PERF-06. */
const baseline = process.env.CARVE_LOAD_BASELINE === 'true';
const password = 'password123';

type MeasuredWindow = Window & { cabinetShownAt?: number };

interface Call {
  readonly name: string;
  readonly start: number;
  end?: number;
  status?: number;
}

/**
 * Holds every answer for the time Production needs. The emulator starts a new process for each
 * concurrent request of one function, which Production does not, so while `replay` is on a read
 * asked for before gets the same answer again after exactly the same time.
 */
async function productionLatency(page: Page) {
  const calls: Call[] = [];
  const origin = { at: 0 };
  // Looked for in every frame: the assertions of Playwright look again only after 0.1-1 s.
  await page.addInitScript(() => {
    const look = () => {
      const shown =
        document.querySelector('[data-cabinet-state="ready"]') &&
        !document.querySelector('.sc-cabinet-home > [role=status]') &&
        document
          .querySelector('[data-dashboard-tile="todayTasks"]')
          ?.checkVisibility({ visibilityProperty: true });
      if (shown) (window as MeasuredWindow).cabinetShownAt = Date.now();
      else requestAnimationFrame(look);
    };
    look();
  });
  const answers = new Map<string, string>();
  const control = {
    replay: false,
    /** Answers the next request with this name with an error of the server. */
    fail: new Set<string>(),
    /** Answers requests with this name after this time instead. */
    slow: new Map<string, number>(),
  };
  await page.route(/identitytoolkit.*accounts:lookup/, async (route) => {
    await new Promise((done) => setTimeout(done, AUTH_MS));
    await route.continue().catch(() => undefined);
  });
  await page.route(/google\.firestore\.v1\.Firestore\/Listen/, async (route) => {
    await new Promise((done) => setTimeout(done, FIRESTORE_MS));
    await route.continue().catch(() => undefined);
  });
  await page.route(/:5001\/.+\/(query|execute)\w+$/, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const { data } = request.postDataJSON() as { data?: { scope?: string; kind?: string } };
    const name = [request.url().split('/').at(-1), data?.scope ?? data?.kind]
      .filter(Boolean)
      .join(':');
    const call: Call = { name, start: Date.now() - origin.at };
    calls.push(call);
    const wait = new Promise((done) => setTimeout(done, control.slow.get(name) ?? CALLABLE_MS));
    const key = `${name} ${JSON.stringify(data)}`;
    let answer: Parameters<typeof route.fulfill>[0];
    if (control.fail.delete(name)) {
      answer = { status: 500, json: { error: { status: 'INTERNAL', message: 'INTERNAL' } } };
    } else if (control.replay && answers.has(key)) {
      answer = { status: 200, contentType: 'application/json', body: answers.get(key) };
    } else {
      const response = await route.fetch().catch(() => undefined);
      if (response?.ok() && name.startsWith('query')) answers.set(key, await response.text());
      answer = response && { response };
    }
    await wait;
    call.end = Date.now() - origin.at;
    if (!answer) return;
    call.status = 'response' in answer ? answer.response!.status() : answer.status;
    const headers = { 'access-control-allow-origin': '*' };
    await route
      .fulfill('response' in answer ? answer : { ...answer, headers })
      .catch(() => undefined);
  });
  return {
    calls,
    control,
    restart: () => {
      calls.length = 0;
      origin.at = Date.now();
    },
    now: () => Date.now() - origin.at,
    at: (time: number) => time - origin.at,
  };
}

type Latency = Awaited<ReturnType<typeof productionLatency>>;

/** The first visit also starts the cold functions of the emulator, so it gets more time. */
async function enterCabinet(
  page: Page,
  latency: Latency,
  account: { email: string; self: string }
) {
  await signInAccount(page, { ...account, password, expectedPath: '/cabinet' });
  await expect(page.locator('[data-cabinet-state="ready"]')).toBeVisible({ timeout: 60_000 });
  await waitForCabinetReady(page, account.self);
  await allAnswered(latency);
}

/** When the last answer came, once nothing has been asked for since. */
async function allAnswered(latency: Latency): Promise<number> {
  let last = 0;
  await expect
    .poll(
      () => {
        last = Math.max(0, ...latency.calls.map((call) => call.end ?? Infinity));
        return latency.now() - last > 1_200;
      },
      { timeout: 90_000, intervals: [100] }
    )
    .toBe(true);
  return last;
}

async function openCabinet(page: Page, latency: Latency, participantId: string) {
  latency.restart();
  await page.goto('/cabinet', { waitUntil: 'commit' });
  await waitForCabinetReady(page, participantId);
  const shownAt = await page.waitForFunction(() => (window as MeasuredWindow).cabinetShownAt);
  const main = latency.at((await shownAt.jsonValue())!);
  return { main, all: Math.max(main, await allAnswered(latency)), calls: [...latency.calls] };
}

const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function measure(page: Page, latency: Latency, participantId: string, title: string) {
  latency.control.replay = true;
  const visits = [];
  for (let visit = 0; visit < 5; visit += 1)
    visits.push(await openCabinet(page, latency, participantId));
  const last = visits.at(-1)!;
  console.log(
    `${title}: main ${median(visits.map((visit) => visit.main))} ms, all ` +
      `${median(visits.map((visit) => visit.all))} ms, callables ` +
      `${visits.map((visit) => visit.calls.length).join('/')}, visits ` +
      `${visits.map((visit) => `${visit.main}/${visit.all}`).join(' ')}\n` +
      last.calls.map((call) => `  ${call.start}-${call.end} ${call.name}`).join('\n')
  );
  return last;
}

const find = (calls: readonly Call[], name: string) => calls.filter((call) => call.name === name);

/** Everything the cabinet reads for its Participant is asked for before the first answers. */
function expectOneWave(calls: readonly Call[]) {
  if (baseline) return;
  const first = Math.min(...calls.map((call) => call.end!));
  for (const name of [
    'queryManagedParticipantPickerReadModels',
    'queryParticipantProgressReadModels:managed',
    'queryLessonBookingReadModels:account_hot',
    'queryLessonBookingReadModels:account_history',
    'queryCourseEnrollmentReadModels:account_hot',
    'queryCourseEnrollmentReadModels:account_history',
    'queryParticipantLessonFeedbackReadModels:managed_participant',
    'queryParticipantLessonFeedbackReadModels:managed_recommendations',
    'queryParticipantAchievementsReadModels:managed',
  ]) {
    const matching = find(calls, name);
    expect.soft(matching, name).toHaveLength(1);
    if (matching[0]) expect.soft(matching[0].start, name).toBeLessThan(first);
  }
}

async function createAccount(children: number) {
  // Letters only: a digit run looks like a phone number to the canonical identity validation.
  const suffix = randomUUID().replace(/[0-9-]/g, (char) =>
    String.fromCharCode(103 + (Number(char) || 0))
  );
  const email = `load-waves-${suffix}@e2e.test`;
  const db = ensureFirestore();
  const uid = await createAuthUser(email, password);
  const names = Array.from({ length: children }, (_, index) => `Child ${index} ${suffix}`);
  const childIds = names.map((_, index) => `participant_waves_${index}_${suffix}`);
  await seedStudentAccount({
    studentUid: uid,
    email,
    displayName: `Parent ${suffix}`,
    ...(children > 0 && {
      childParticipantId: childIds[0],
      childParticipantManagementId: `management_waves_0_${suffix}`,
      childDisplayName: names[0],
    }),
  });
  for (let index = 1; index < children; index += 1) {
    const person = (await db.doc(`participants/${childIds[0]}`).get()).data()!;
    const managed = (
      await db.doc(`participant_management/management_waves_0_${suffix}`).get()
    ).data()!;
    const participantManagementId = `management_waves_${index}_${suffix}`;
    await db.doc(`participants/${childIds[index]}`).set({
      ...person,
      participantId: childIds[index],
      displayName: names[index],
      management: { kind: 'managed', participantManagementId },
    });
    await db.doc(`participant_management/${participantManagementId}`).set({
      ...managed,
      participantManagementId,
      participantId: childIds[index],
    });
  }
  return { uid, email, suffix, names, childIds, self: selfParticipantIdFromAccountId(uid) };
}

async function seedHistory(account: Awaited<ReturnType<typeof createAccount>>, lessons: number) {
  const db = ensureFirestore();
  const batch = db.batch();
  const { workspaceInstructorId } = loadRuntimeConfig();
  const ids: string[] = [];
  const audit = {
    createdByCommandId: `seed_${account.suffix}`,
    lastChangedByCommandId: `seed_${account.suffix}`,
    correlationId: `seed_${account.suffix}`,
  };
  for (let index = 0; index < lessons; index += 1) {
    const letters = String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26));
    const bookingId = `booking_waves_${letters}_${account.suffix}`;
    const startsAt = timestampFromDate(new Date(Date.now() - (index + 2) * 86_400_000));
    const endsAt = timestampFromDate(new Date(Date.now() - (index + 2) * 86_400_000 + 3_600_000));
    const participantIds = [index % 2 ? account.childIds[0] : account.self];
    const paymentId = paymentIdFromBookingId(bookingId);
    ids.push(`bookings/${bookingId}`, `payments/${paymentId}`);
    batch.set(
      db.doc(`bookings/${bookingId}`),
      BookingSchema.parse({
        bookingId,
        paymentId,
        payerAccountId: account.uid,
        attribution: {
          bookingOrigin: 'account',
          bookedBy: { kind: 'account', accountId: account.uid },
        },
        party: { kind: 'individual', participantIds },
        occurrence: {
          occurrenceId: `occurrence_waves_${letters}_${account.suffix}`,
          instructorId: workspaceInstructorId,
          interval: { startsAt, endsAt },
          timeZone: 'Asia/Almaty',
          scheduleRevision: 1,
          serviceParty: { participantIds, frozenAt: startsAt },
        },
        lifecycle: { status: 'completed', completedAt: endsAt },
        revision: 1,
        createdAt: startsAt,
        updatedAt: endsAt,
        audit,
      })
    );
    batch.set(
      db.doc(`payments/${paymentId}`),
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
        payerAccountId: account.uid,
        incrementalRequirements: [],
        revision: 1,
        eventRevision: 1,
        createdAt: startsAt,
        updatedAt: endsAt,
      })
    );
  }
  await batch.commit();
  return () => Promise.all(ids.map((path) => db.doc(path).delete()));
}

test.beforeEach(() => {
  test.setTimeout(180_000);
});

const readyHint = (page: Page) => page.evaluate(() => localStorage.getItem('carve:ready-account'));

test('a client without dependents gets the cabinet in one wave', async ({ page }) => {
  const account = await createAccount(0);
  const latency = await productionLatency(page);
  await enterCabinet(page, latency, account);
  expectOneWave((await measure(page, latency, account.self, 'client')).calls);
});

test('a parent with a long history gets the cabinet in one wave', async ({ page }) => {
  const account = await createAccount(3);
  // Fewer than one page: every page of the history is one more request by design.
  const removeHistory = await seedHistory(account, 22);
  try {
    const latency = await productionLatency(page);
    await enterCabinet(page, latency, account);
    expectOneWave((await measure(page, latency, account.self, 'parent')).calls);
  } finally {
    await removeHistory();
  }
});

test.describe('states of the cabinet', () => {
  test.skip(baseline, 'Checks the changes of CA-PERF-06.');

  test('a new Account reads nothing before the server has initialized it', async ({ page }) => {
    const account = await createAccount(0);
    const db = ensureFirestore();
    const { email, displayName } = (await db.doc(`users/${account.uid}`).get()).data()!;
    const management = await db
      .collection('participant_management')
      .where('accountId', '==', account.uid)
      .get();
    // Only the presentation profile is left, as the sign-up form creates it.
    await Promise.all(management.docs.map((doc) => doc.ref.delete()));
    await db.doc(`participants/${account.self}`).delete();
    await db.doc(`users/${account.uid}`).set({
      uid: account.uid,
      email,
      displayName,
      role: 'user',
      avatarUrl: '',
      dataScope: 'live',
    });

    const latency = await productionLatency(page);
    latency.restart();
    await enterCabinet(page, latency, account);
    const provisioned = find(latency.calls, 'executeCanonicalCommand:provision_self_participant');
    expect(provisioned.length).toBeGreaterThan(0);
    // The server refuses these reads until the command has been carried out.
    const requested = Math.min(...provisioned.map((call) => call.start));
    const reads = latency.calls.filter((call) =>
      /managed|account_|ParticipantPicker/.test(call.name)
    );
    expect(reads.length).toBeGreaterThan(5);
    for (const call of reads) {
      expect(call.start, call.name).toBeGreaterThan(requested);
      expect(call.status, call.name).toBe(200);
    }
    expect(await readyHint(page)).toBe(account.uid);
  });

  test('switching to a child reads the child once and leaves the list alone', async ({ page }) => {
    const account = await createAccount(2);
    const latency = await productionLatency(page);
    await enterCabinet(page, latency, account);
    latency.restart();
    await page
      .locator('[data-testid="navbar-participant-switcher"]:visible')
      .locator(`[data-participant-id="${account.childIds[0]}"]`)
      .click();
    await waitForCabinetReady(page, account.childIds[0]!);
    await allAnswered(latency);
    const names = latency.calls.map((call) => call.name);
    expect(names.filter((name) => name.includes('ParticipantPicker'))).toEqual([]);
    for (const name of [
      'queryCourseEnrollmentReadModels:account_hot',
      'queryCourseEnrollmentReadModels:account_history',
      'queryParticipantLessonFeedbackReadModels:managed_participant',
      'queryParticipantLessonFeedbackReadModels:managed_recommendations',
    ])
      expect.soft(find(latency.calls, name), name).toHaveLength(1);
  });

  test('the next Account never sees anything of the previous one', async ({ page }) => {
    const parent = await createAccount(2);
    const next = await createAccount(0);
    const latency = await productionLatency(page);
    await enterCabinet(page, latency, parent);
    expect(await readyHint(page)).toBe(parent.uid);
    await signOutAccount(page);
    expect(await readyHint(page)).toBeNull();

    // From here on every state of every page is watched for the names of the previous family.
    await page.addInitScript((suffix) => {
      const seen = () => {
        if (document.body?.textContent?.includes(suffix)) sessionStorage.setItem('leak', suffix);
      };
      new MutationObserver(seen).observe(document, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }, parent.suffix);
    await enterCabinet(page, latency, next);
    await openCabinet(page, latency, next.self);
    expect(await page.evaluate(() => sessionStorage.getItem('leak'))).toBeNull();
    expect(await readyHint(page)).toBe(next.uid);
  });

  test('main data does not wait for a slow secondary read', async ({ page }) => {
    const account = await createAccount(0);
    const latency = await productionLatency(page);
    await enterCabinet(page, latency, account);
    latency.control.replay = true;
    for (const name of [
      'queryParticipantLessonFeedbackReadModels:managed_participant',
      'queryParticipantLessonFeedbackReadModels:managed_recommendations',
      'queryCourseEnrollmentReadModels:account_history',
      'queryLessonBookingReadModels:account_history',
    ])
      latency.control.slow.set(name, 9_000);
    const { main, all } = await openCabinet(page, latency, account.self);
    expect(main).toBeLessThan(8_000);
    expect(all).toBeGreaterThan(9_000);
  });

  test('a failed list offers a retry and failed courses are asked for once more', async ({
    page,
  }) => {
    const account = await createAccount(1);
    const latency = await productionLatency(page);
    await enterCabinet(page, latency, account);
    latency.control.fail.add('queryManagedParticipantPickerReadModels');
    // Without the courses of the Account those of the Participant are read on their own.
    latency.control.fail.add('queryCourseEnrollmentReadModels:account_hot');
    latency.restart();
    await page.goto('/cabinet', { waitUntil: 'commit' });
    await page.getByRole('main').getByRole('button', { name: 'Retry', exact: true }).click();
    await waitForCabinetReady(page, account.self);
    await allAnswered(latency);
    const courses = find(latency.calls, 'queryCourseEnrollmentReadModels:account_hot');
    expect(courses.map((call) => call.status)).toEqual([500, 200]);
    const lists = find(latency.calls, 'queryManagedParticipantPickerReadModels');
    expect(lists.map((call) => call.status)).toEqual([500, 200]);
    await expect(
      page.locator(
        `[data-testid="navbar-participant-switcher"]:visible [data-participant-id="${account.childIds[0]}"]`
      )
    ).toBeVisible();
  });
});
