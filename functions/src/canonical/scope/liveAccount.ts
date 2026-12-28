import type { Firestore } from 'firebase-admin/firestore';
import { isLiveCanonicalRecord, type AccountId } from '@ski-academy/shared-domain';
import { requireActiveAccount } from '../../security/activeAccount';
import {
  createReadModelRequestContext,
  type ReadModelRequestContext,
} from '../readModels/readModelRequestContext';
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

/**
 * Reads the current Account: it must be canonical, active and LIVE. With the request
 * context every check of one request decides on the same Account snapshot.
 */
export async function requireLiveAccount(
  firestore: Firestore,
  accountId: AccountId,
  readContext: ReadModelRequestContext = createReadModelRequestContext(firestore)
): Promise<void> {
  const profile = (await readContext.accountRecord(accountId)).data();
  requireActiveAccount(accountId, profile);
  requireLiveAccountRecord(profile);
}
