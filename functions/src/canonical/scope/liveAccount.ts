import type { Firestore } from 'firebase-admin/firestore';
import { isLiveCanonicalRecord, type AccountId } from '@ski-academy/shared-domain';
import { requireActiveAccount } from '../../security/activeAccount';
import { testSessionsRetiredHttpsError } from './retiredTestSessions';

/**
 * Refuses a former TestActor by its own Account record. The deleted `test_actors`
 * registry is not consulted, so the refusal also holds after a restore from a backup.
 */
export function requireLiveAccountRecord(profile: Record<string, unknown> | undefined): void {
  if (profile !== undefined && !isLiveCanonicalRecord(profile)) {
    throw testSessionsRetiredHttpsError();
  }
}

/** Reads the current Account: it must be canonical, active and LIVE. */
export async function requireLiveAccount(
  firestore: Firestore,
  accountId: AccountId
): Promise<void> {
  const profile = (await firestore.collection('users').doc(accountId).get()).data();
  requireActiveAccount(accountId, profile);
  requireLiveAccountRecord(profile);
}
