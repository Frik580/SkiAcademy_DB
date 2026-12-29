import type { ProfileState } from './profileStore';

/**
 * Remembers which Account this browser last saw ready for canonical reads, so that a reload does not
 * wait for the profile snapshot before its first reads. A loading hint only: the server authorizes
 * every read as before, and the snapshot decides as soon as it arrives.
 */
const KEY = 'carve:ready-account';

export function rememberReadyAccount(accountId: string): void {
  try {
    if (localStorage.getItem(KEY) !== accountId) localStorage.setItem(KEY, accountId);
  } catch {
    // Without storage the reads wait for the profile snapshot.
  }
}

export function forgetReadyAccount(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was remembered either.
  }
}

function wasReady(accountId: string): boolean {
  try {
    return localStorage.getItem(KEY) === accountId;
  } catch {
    return false;
  }
}

type ReadinessState = Pick<
  ProfileState,
  'canonicalReadyAccountId' | 'profileLoading' | 'userProfile'
>;

/**
 * The signed-in Account whose canonical data may be requested now: confirmed by the snapshot, or
 * expected to be ready while that snapshot is on its way. Money and commands use the confirmed
 * `canonicalReadyAccountId` instead.
 */
export function readableAccountId(
  state: ReadinessState,
  signedInAccountId: string | undefined
): string | undefined {
  if (!signedInAccountId) return undefined;
  if (state.canonicalReadyAccountId === signedInAccountId) return signedInAccountId;
  const awaitsSnapshot = state.profileLoading && state.userProfile === null;
  return awaitsSnapshot && wasReady(signedInAccountId) ? signedInAccountId : undefined;
}
