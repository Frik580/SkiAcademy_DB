import { expect, type Page } from '@playwright/test';
import { CABINET_LOADING_LIMIT_MS } from '../src/features/student-cabinet/useCabinetFirstLoading';

/** Authenticated route mounted and managed Participant selection resolved.
 * Tile-specific content (XP, Next Step, etc.) still needs its own assertions.
 */
export async function waitForCabinetReady(page: Page, participantId: string): Promise<void> {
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
 * The app itself stops waiting after CABINET_LOADING_LIMIT_MS.
 */
export async function waitForCabinetTiles(page: Page): Promise<void> {
  await expect(page.locator('.sc-dashboard')).toBeVisible({
    timeout: CABINET_LOADING_LIMIT_MS + 5_000,
  });
}
