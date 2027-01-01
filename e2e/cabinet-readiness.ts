import { expect, type Page, type Request } from '@playwright/test';
import { CABINET_LOADING_LIMIT_MS } from '../src/features/student-cabinet/useCabinetFirstLoading';

/**
 * Time for the lazy cabinet route to load and mount. On Windows, Chromium was measured to freeze for
 * 10 s on local files, sometimes twice in a row. Each wait below starts only after the mount, so
 * such a freeze does not use up the time the cabinet itself is given.
 */
const CABINET_MOUNT_TIMEOUT_MS = 30_000;

/** Without these answers the cabinet has not loaded, whatever it shows. */
const CABINET_READS = [
  'queryManagedParticipantPickerReadModels',
  'queryParticipantProgressReadModels',
  'queryLessonBookingReadModels',
  'queryCourseEnrollmentReadModels',
];

/** Authenticated route mounted and managed Participant selection resolved.
 * Tile-specific content (XP, Next Step, etc.) still needs its own assertions.
 */
export async function waitForCabinetReady(page: Page, participantId: string): Promise<void> {
  await expect(page.getByRole('main').getByTestId('student-cabinet')).toBeAttached({
    timeout: CABINET_MOUNT_TIMEOUT_MS,
  });
  // Scope badges are decorative and may be absent on a tab or for one person.
  // The shell contract survives reloads, tab navigation and Participant changes.
  await expect(
    page.getByRole('main').locator(
      `[data-testid="student-cabinet"][data-cabinet-state="ready"][data-cabinet-participant-id="${participantId}"]`
    )
  ).toBeVisible();
}

/**
 * After a load or a participant switch the tiles are already in the DOM with their text, but hidden
 * until the cabinet has loaded: text assertions pass on them, focus and clicks do not reach them.
 * The app itself stops waiting after CABINET_LOADING_LIMIT_MS, counted from the mount, and then shows
 * the tiles even if the server is silent. To prove that the cabinet loaded, use expectCabinetLoaded().
 */
export async function waitForCabinetTiles(page: Page): Promise<void> {
  const dashboard = page.locator('.sc-dashboard');
  await expect(dashboard).toBeAttached({ timeout: CABINET_MOUNT_TIMEOUT_MS });
  await expect(dashboard).toBeVisible({ timeout: CABINET_LOADING_LIMIT_MS + 5_000 });
}

/** Run `load` and require the tiles, the selected Participant and successful answers to the reads. */
export async function expectCabinetLoaded(
  page: Page,
  participantId: string,
  load: () => Promise<unknown>
): Promise<void> {
  const unanswered = new Set(CABINET_READS);
  // Only requests sent from here on count: a late answer to the previous page must not.
  const onRequest = async (request: Request) => {
    const name = new URL(request.url()).pathname.split('/').at(-1)!;
    if (!unanswered.has(name)) return;
    const response = await request.response().catch(() => null);
    if (response?.ok()) unanswered.delete(name);
  };
  page.on('request', onRequest);
  try {
    await load();
    await waitForCabinetTiles(page);
    await waitForCabinetReady(page, participantId);
    await expect.poll(() => [...unanswered], 'cabinet reads without an answer').toEqual([]);
  } finally {
    page.off('request', onRequest);
  }
}
