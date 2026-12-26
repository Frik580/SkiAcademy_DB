import type { Firestore } from 'firebase-admin/firestore';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { ReadModelAdministratorActor } from '@ski-academy/shared-domain';
import { resolveCallableAdministratorActor } from './resolveCallableAdministrator';
import { createReadModelRequestContext, type ReadModelRequestContext } from './readModelRequestContext';
import { requireLiveAccount } from '../scope/liveAccount';
import { requireAdministratorAccountSessionPolicy } from '../../security/administratorSession';

export async function resolveAdministratorCanonicalRead(
  firestore: Firestore,
  authUid: string | undefined,
  token?: DecodedIdToken | null
): Promise<{
  readonly actor: ReadModelAdministratorActor;
  readonly readContext: ReadModelRequestContext;
}> {
  const readContext = createReadModelRequestContext(firestore);
  const actor = await resolveCallableAdministratorActor(firestore, authUid, readContext);
  await requireLiveAccount(firestore, actor.accountId);
  if (token !== undefined) {
    requireAdministratorAccountSessionPolicy((await readContext.account(actor.accountId)).data(), token ?? undefined);
  }
  return { actor, readContext };
}
