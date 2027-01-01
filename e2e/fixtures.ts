import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, type Request, type TestInfo } from '@playwright/test';
import type { E2ERuntimeConfig } from './global-setup';
import { DEFAULT_LESSON_DURATION_MINUTES } from './emulator-config';
import { translations } from '../src/lib/i18n/translations';

const runtimeConfigPath = join(dirname(fileURLToPath(import.meta.url)), '.runtime-config.json');

export interface BookingSlotSelection {
  localDate: string;
  localTime: string;
  timezone: string;
  durationMinutes: number;
}

const REPEAT_TIME_SLOTS = [
  '08:00',
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
] as const;

function simpleHash(input: string): number {
  let hash = 0;
  for (const char of input) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash;
}

export interface E2ETestIsolation {
  repeatEachIndex: number;
  title: string;
  workerIndex?: number;
}

export function isolatedCourseId(
  kind: 'instructor' | 'enrollment',
  testInfo: E2ETestIsolation
): string {
  return `course_e2e_${kind}_w${testInfo.workerIndex ?? 0}_r${testInfo.repeatEachIndex}`;
}

export function isolatedCourseDayOffset(
  baseOffset: number,
  testInfo: Pick<TestInfo, 'config' | 'project' | 'repeatEachIndex'>
): number {
  const projectIndex = testInfo.config.projects.findIndex(
    (project) => project.name === testInfo.project.name
  );
  if (projectIndex < 0) throw new Error('E2E course project is missing from Playwright config.');
  return baseOffset + testInfo.repeatEachIndex * testInfo.config.projects.length + projectIndex;
}

const browserDiagnostics = new WeakMap<Page, string[]>();
const pendingRequests = new WeakMap<Page, Set<Request>>();

/** Capture secondary pages before their manually owned context is closed. */
export async function captureBrowserFailure(page: Page, info: TestInfo): Promise<void> {
  await info.attach('admin-browser-state', {
    body: JSON.stringify(
      {
        url: page.url(),
        errors: browserDiagnostics.get(page) ?? [],
        pendingRequests: [...(pendingRequests.get(page) ?? [])].map((request) => ({
          url: request.url(),
          method: request.method(),
          resourceType: request.resourceType(),
        })),
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
  const captures = await Promise.allSettled([
    page.content().then((body) => info.attach('admin-dom', { body, contentType: 'text/html' })),
    page
      .screenshot({ timeout: 5_000 })
      .then((body) => info.attach('admin-screenshot', { body, contentType: 'image/png' })),
  ]);
  await info.attach('admin-capture-errors', {
    body: JSON.stringify(
      captures.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []))
    ),
    contentType: 'application/json',
  });
}

export function watchBrowserFailures(page: Page): () => void {
  const failures: string[] = [];
  const diagnostics: string[] = [];
  const pending = new Set<Request>();
  pendingRequests.set(page, pending);
  page.on('request', (request) => pending.add(request));
  page.on('requestfinished', (request) => pending.delete(request));
  page.on('requestfailed', (request) => pending.delete(request));
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) diagnostics.push(`navigation: ${frame.url()}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => diagnostics.push(`uncaught: ${error.stack ?? error.message}`));
  page.on('requestfailed', (request) =>
    diagnostics.push(
      `requestfailed: ${request.method()} ${request.url()} ${request.failure()?.errorText}`
    )
  );
  page.on('response', (response) => {
    if (response.status() >= 400) diagnostics.push(`http: ${response.status()} ${response.url()}`);
  });
  browserDiagnostics.set(page, diagnostics);
  page.on('pageerror', (error) => failures.push(`uncaught: ${error.message}`));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /permission-denied|FirebaseError:.*INTERNAL|UnhandledPromiseRejection/i.test(message.text())
    ) {
      failures.push(`console: ${message.text()}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 500 && /127\.0\.0\.1:5001/.test(response.url())) {
      failures.push(`callable: ${response.status()} ${response.url()}`);
    }
  });
  return () => expect(failures).toEqual([]);
}

export function uniqueDayOffset(baseOffset: number, testInfo: E2ETestIsolation): number {
  return baseOffset + testInfo.repeatEachIndex * 28;
}

export function uniqueTimeSlot(testInfo: E2ETestIsolation): string {
  const index = (simpleHash(testInfo.title) + testInfo.repeatEachIndex) % REPEAT_TIME_SLOTS.length;
  return REPEAT_TIME_SLOTS[index]!;
}

export function loadRuntimeConfig(): E2ERuntimeConfig {
  return JSON.parse(readFileSync(runtimeConfigPath, 'utf8')) as E2ERuntimeConfig;
}

/** Wait for persisted Firebase sign-out before another helper navigates/reloads. */
export async function signOutAccount(page: Page, language: 'en' | 'ru' = 'en'): Promise<void> {
  const completed = page.locator('[id^="toast-"]').filter({
    has: page.getByText(translations[language].loggedOutDesc, { exact: true }),
  });
  const previousIds = await completed.evaluateAll((nodes) => nodes.map((node) => node.id));
  await page.getByRole('button', { name: translations[language].signOut, exact: true }).click();
  // Guest chrome appears on the synchronous local reset. AppShell emits this
  // notification only after handleSignOut (including Firebase persistence) resolves.
  // Require a new toast so a previous sign-out cannot satisfy this wait.
  await expect
    .poll(() =>
      completed.evaluateAll(
        (nodes, ids) => nodes.some((node) => !ids.includes(node.id)),
        previousIds
      )
    )
    .toBe(true);
  await expect(
    page.getByRole('button', { name: translations[language].signIn, exact: true }).first()
  ).toBeVisible();
}

/** Requires a fresh context or completed signOutAccount; never reuse a restored principal. */
export async function signInAccount(
  page: Page,
  credentials: { email: string; password: string; expectedPath?: '/cabinet' | '/instructor' },
  beforeSubmit?: () => void | Promise<void>
): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Sign In', exact: true }).first().click();
  const authModal = page
    .getByRole('dialog')
    .filter({ has: page.getByPlaceholder('Email Address') });
  await expect(authModal).toBeVisible();
  await authModal.getByPlaceholder('Email Address').fill(credentials.email);
  await authModal.getByPlaceholder('Password').fill(credentials.password);
  const submit = authModal.getByRole('button', { name: 'Sign In', exact: true });
  await expect(submit).toBeEnabled();
  await beforeSubmit?.();
  await submit.click();
  if (credentials.expectedPath) {
    await expect(page).toHaveURL(new RegExp(`${credentials.expectedPath}(?:/|$)`));
  } else {
    await expect(page.getByRole('button', { name: 'Sign Out' })).toBeVisible();
  }
}

export async function signInStudent(
  page: Page,
  config: Pick<E2ERuntimeConfig, 'studentEmail' | 'studentPassword'> = loadRuntimeConfig()
): Promise<void> {
  await signInAccount(page, {
    email: config.studentEmail,
    password: config.studentPassword,
    expectedPath: '/cabinet',
  });
}

/**
 * Unfinished requests to the Functions and Auth emulators, by name. The chat stream is left out:
 * it stays open for as long as a chat is on the page, so waiting for it to finish never ends.
 */
export function trackFirebaseRequests(page: Page): {
  pending: () => string[];
  count: () => number;
} {
  const pending = new Map<Request, string>();
  let count = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    const name = url.pathname.split('/').at(-1)!;
    if (url.hostname !== '127.0.0.1' || !['5001', '9299'].includes(url.port)) return;
    if (name === 'chatMessagesStream') return;
    pending.set(request, name);
    count += 1;
  });
  page.on('requestfinished', (request) => pending.delete(request));
  page.on('requestfailed', (request) => pending.delete(request));
  return { pending: () => [...pending.values()], count: () => count };
}

export async function signInStudentB(page: Page, config = loadRuntimeConfig()): Promise<void> {
  await signInStudent(page, {
    studentEmail: config.studentBEmail,
    studentPassword: config.studentBPassword,
  });
}

export async function openGuestBookingModal(page: Page, instructorName: string): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: instructorName })).toBeVisible({
    timeout: 20_000,
  });
  await page
    .locator('.ui-list-row')
    .filter({ has: page.getByRole('heading', { name: instructorName }) })
    .getByRole('button', { name: 'Book Lesson' })
    .click();
  await expect(page.getByRole('dialog', { name: new RegExp(instructorName) })).toBeVisible();
}

export async function openStudentBookingModal(
  page: Page,
  config = loadRuntimeConfig(),
  { authenticated = false }: { authenticated?: boolean } = {}
): Promise<void> {
  if (!authenticated) await signInStudent(page, config);
  await page.getByRole('button', { name: 'Book Lesson' }).click();
  await expect(page.getByRole('dialog', { name: 'Choose a coach' })).toBeVisible();
  await page.getByRole('button').filter({ hasText: config.instructorName }).first().click();
}

function getBookingModal(page: Page) {
  return page.locator('.ui-modal').filter({
    has: page.getByRole('button', { name: 'Select Date', exact: true }),
  });
}

function buildTargetDate(dayOffset: number): Date {
  const bookingDate = new Date();
  bookingDate.setHours(0, 0, 0, 0);
  bookingDate.setDate(bookingDate.getDate() + dayOffset);
  return bookingDate;
}

function formatLocalDate(dayOffset: number): string {
  const bookingDate = buildTargetDate(dayOffset);
  const year = bookingDate.getFullYear();
  const month = String(bookingDate.getMonth() + 1).padStart(2, '0');
  const day = String(bookingDate.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getMonthLabel(date: Date, locale = 'en-US'): string {
  const formatter = new Intl.DateTimeFormat(locale, { month: 'long' });
  const label = formatter.format(date);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function normalizeTimeLabel(time: string): string {
  const match = time.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return time.trim();
  }
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export async function ensureParticipantSelected(
  bookingModal: ReturnType<typeof getBookingModal>,
  participantDisplayName: string
): Promise<void> {
  const button = bookingModal.getByRole('button', { name: participantDisplayName });
  const className = (await button.getAttribute('class')) ?? '';
  if (!className.includes('border-[var(--accent)]')) {
    await button.click();
  }
}

function formatShortMonth(date: Date, locale = 'en-US'): string {
  return new Intl.DateTimeFormat(locale, { month: 'short' }).format(date);
}

function displayMatchesTargetDate(display: string, targetDate: Date): boolean {
  const day = targetDate.getDate();
  const monthLabel = getMonthLabel(targetDate);
  const shortMonth = formatShortMonth(targetDate);
  const hasDay = new RegExp(`\\b${day}\\b`).test(display);
  const hasYear = display.includes(String(targetDate.getFullYear()));
  const hasMonth =
    display.includes(shortMonth) ||
    display.toLowerCase().includes(monthLabel.slice(0, 3).toLowerCase());
  return hasDay && hasMonth && hasYear;
}

export async function selectBookingDateInModal(page: Page, dayOffset: number): Promise<void> {
  const bookingModal = getBookingModal(page);
  const targetDate = buildTargetDate(dayOffset);
  const monthLabel = getMonthLabel(targetDate);
  const dayLabel = String(targetDate.getDate());

  const dateButton = bookingModal.getByRole('button', { name: 'Select Date', exact: true });
  const currentDisplay = ((await dateButton.locator('span').first().textContent()) ?? '').trim();

  if (displayMatchesTargetDate(currentDisplay, targetDate)) {
    return;
  }

  await dateButton.click();
  await expect(dateButton).toHaveAttribute('aria-expanded', 'true');

  if (!currentDisplay.includes(String(targetDate.getFullYear()))) {
    const yearButton = bookingModal.getByRole('button', {
      name: String(targetDate.getFullYear()),
      exact: true,
    });
    await yearButton.scrollIntoViewIfNeeded();
    await yearButton.click();
    if ((await dateButton.getAttribute('aria-expanded')) !== 'true') {
      await dateButton.click();
    }
  }

  const currentHasTargetMonth =
    currentDisplay.includes(formatShortMonth(targetDate)) ||
    currentDisplay.toLowerCase().includes(monthLabel.slice(0, 3).toLowerCase());

  if (!currentHasTargetMonth) {
    const monthButton = bookingModal.getByRole('button', { name: monthLabel, exact: true });
    await monthButton.scrollIntoViewIfNeeded();
    await monthButton.click();
    if ((await dateButton.getAttribute('aria-expanded')) !== 'true') {
      await dateButton.click();
    }
  }

  await expect(dateButton).toHaveAttribute('aria-expanded', 'true');
  const dayButton = bookingModal.getByRole('button', { name: dayLabel, exact: true });
  await dayButton.scrollIntoViewIfNeeded();
  await expect(dayButton).toBeVisible({ timeout: 10_000 });
  await dayButton.click();

  if ((await dateButton.getAttribute('aria-expanded')) === 'true') {
    await page.keyboard.press('Escape');
  }
  await expect
    .poll(async () =>
      displayMatchesTargetDate(
        ((await dateButton.locator('span').first().textContent()) ?? '').trim(),
        targetDate
      )
    )
    .toBe(true);
}

export async function fillBookingSelectors(
  page: Page,
  dayOffset = 1,
  options?: {
    participantDisplayName?: string;
    time?: string;
  }
): Promise<BookingSlotSelection> {
  const bookingModal = getBookingModal(page);
  const localDate = formatLocalDate(dayOffset);

  if (options?.participantDisplayName) {
    await ensureParticipantSelected(bookingModal, options.participantDisplayName);
  }

  const dateButton = bookingModal.getByRole('button', { name: 'Select Date', exact: true });
  await expect(dateButton).toBeVisible();
  await selectBookingDateInModal(page, dayOffset);

  const timeButton = bookingModal.getByRole('button', { name: 'Time Slot', exact: true });
  await expect(timeButton).toBeEnabled({ timeout: 20_000 });
  await expect
    .poll(async () => /\d{1,2}:\d{2}/.test((await timeButton.textContent()) ?? ''), {
      timeout: 20_000,
    })
    .toBe(true);

  await timeButton.click();
  if (options?.time) {
    await bookingModal.getByRole('button', { name: options.time, exact: true }).click();
  } else {
    await bookingModal
      .getByRole('button', { name: /^\d{1,2}:\d{2}$/ })
      .first()
      .click();
  }

  const localTime = normalizeTimeLabel(
    options?.time ?? ((await timeButton.textContent())?.match(/\d{1,2}:\d{2}/)?.[0] ?? '').trim()
  );
  const timezone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  return {
    localDate,
    localTime,
    timezone,
    durationMinutes: DEFAULT_LESSON_DURATION_MINUTES,
  };
}

export async function submitGuestBookingApplication(page: Page): Promise<void> {
  const bookingModal = getBookingModal(page);
  const submit = bookingModal.getByRole('button', { name: 'Send request', exact: true });

  const invalidFields = await submit.evaluate((button: HTMLButtonElement) =>
    Array.from(button.form?.elements ?? []).flatMap((control) => {
      if (
        (control instanceof HTMLInputElement ||
          control instanceof HTMLSelectElement ||
          control instanceof HTMLTextAreaElement) &&
        !control.validity.valid
      ) {
        return `${control.labels?.[0]?.textContent?.trim() ?? control.name}: ${control.validationMessage}`;
      }
      return [];
    })
  );
  expect(invalidFields, 'Guest booking blocked by browser form validation').toEqual([]);
  await submit.click();

  const success = page.getByRole('heading', { name: 'Request created', exact: true });
  const error = page
    .getByText(/^(Booking Error|Missing Details)$/)
    .or(page.getByRole('alert').filter({ hasText: 'Booking not created' }));
  let outcome = 'pending';
  let errorText = '';
  await expect
    .poll(async () => {
      if (await error.first().isVisible()) {
        errorText = (await error.allTextContents()).join('; ');
        outcome = 'error';
      } else if (await success.isVisible()) {
        outcome = 'success';
      } else if (!(await bookingModal.isVisible())) {
        outcome = 'closed';
      }
      return outcome;
    })
    .not.toBe('pending');
  expect(outcome, `Guest booking failed: ${errorText}`).not.toBe('error');
}

export async function fillGuestParticipantFields(
  page: Page,
  profile: {
    age: number;
    discipline: 'ski' | 'snowboard';
    skillLevel: 'beginner' | 'intermediate' | 'advanced' | 'freeride' | 'freestyle';
  }
): Promise<void> {
  const bookingModal = getBookingModal(page);
  await bookingModal
    .getByRole('spinbutton', { name: 'Age (years) *', exact: true })
    .fill(String(profile.age));
  await bookingModal
    .getByRole('combobox', { name: 'Discipline *', exact: true })
    .selectOption(profile.discipline);

  const skillLabels = {
    beginner: '🟢 Beginner',
    intermediate: '🔵 Intermediate',
    advanced: '🔴 Advanced',
    freeride: '🏔️ Off-Piste / Freeride',
    freestyle: '🛹 Terrain Park Freestyle',
  };
  const stage = bookingModal.getByRole('button', { name: 'Lesson Stage', exact: true });
  await stage.click();
  await bookingModal
    .getByRole('button', { name: skillLabels[profile.skillLevel], exact: true })
    .click();
  await page.keyboard.press('Escape');
  await expect(stage).toHaveText(skillLabels[profile.skillLevel]);
}

export async function submitStudentBookingConfirmation(page: Page): Promise<void> {
  const bookingModal = getBookingModal(page);
  await page.getByRole('button', { name: /Confirm — deduct .+ from balance/ }).click();
  await expect
    .poll(
      async () => {
        const modalOpen = await bookingModal.isVisible().catch(() => false);
        const hasSuccess = (await page.getByText('Lesson Booked!').count()) > 0;
        const hasError = (await page.getByText('Booking Error').count()) > 0;
        return !modalOpen || hasSuccess || hasError;
      },
      { timeout: 30_000 }
    )
    .toBe(true);
  await expect(page.getByText('Booking Error')).toHaveCount(0);
}

export async function openMyLessons(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'My Lessons' }).click();
}

export async function cancelLessonBookingFromCabinet(page: Page): Promise<void> {
  await openMyLessons(page);
  const cancelButton = page.getByRole('button', { name: 'Cancel Booking & Refund' }).first();
  await expect(cancelButton).toBeVisible({ timeout: 30_000 });
  await cancelButton.click();
  const confirmModal = page.locator('.ui-modal-overlay').filter({ hasText: 'Confirm Action' });
  await confirmModal
    .getByPlaceholder('Please explain why you need to cancel this lesson...')
    .fill('E2E cancellation');
  await confirmModal.getByRole('button', { name: 'Confirm', exact: true }).click();
}

export async function waitForNewBlockingBookingForPayer(
  payerAccountId: string,
  beforeBookingIds: ReadonlySet<string>,
  predicate: (booking: {
    bookingId: string;
    lifecycleStatus: string;
    participantIds: readonly string[];
  }) => boolean = () => true
): Promise<{ bookingId: string; lifecycleStatus: string; participantIds: readonly string[] }> {
  const { listBlockingBookingsForPayer } = await import('./firestore-admin');
  let found: {
    bookingId: string;
    lifecycleStatus: string;
    participantIds: readonly string[];
  } | null = null;

  await expect
    .poll(async () => {
      const bookings = await listBlockingBookingsForPayer(payerAccountId);
      found =
        bookings.find(
          (booking) => !beforeBookingIds.has(booking.bookingId) && predicate(booking)
        ) ?? null;
      return found?.bookingId ?? null;
    })
    .not.toBeNull();

  return found!;
}

export { expect };
