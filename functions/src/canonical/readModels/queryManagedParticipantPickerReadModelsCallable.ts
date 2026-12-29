import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  QueryManagedParticipantPickerReadModelsInputSchema,
  parseManagedParticipantPickerAccountId,
  rejectSpoofedManagedParticipantPickerInput,
  type QueryManagedParticipantPickerReadModelsResult,
} from '@ski-academy/shared-domain';
import { queryManagedParticipantPickerReadModels } from './managedParticipantPickerReadModels';
import { requireAdministratorAccountSessionPolicy } from '../../security/administratorSession';
import { resolveCallableAdministratorActor } from './resolveCallableAdministrator';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryManagedParticipantPickerReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryManagedParticipantPickerReadModelsResult> => {
    const raw = request.data ?? {};
    rejectSpoofedManagedParticipantPickerInput(raw);
    const input = parseReadModelCallableData(
      QueryManagedParticipantPickerReadModelsInputSchema,
      raw
    );

    if (!request.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const readContext = createReadModelRequestContext(firestore);
    const isAdministrator = input.accountId !== undefined;
    const actor = isAdministrator
      ? await resolveCallableAdministratorActor(firestore, request.auth.uid, readContext)
      : undefined;
    const targetAccountId = input.accountId
      ? input.accountId
      : parseManagedParticipantPickerAccountId(request.auth.uid).success
        ? parseManagedParticipantPickerAccountId(request.auth.uid).data
        : undefined;
    if (!targetAccountId) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }
    const resolverAccountId = actor?.accountId ?? targetAccountId;
    if (!isAdministrator) readContext.startActiveManagementForAccount(targetAccountId);
    await requireLiveAccount(firestore, resolverAccountId, readContext);
    if (actor) {
      requireAdministratorAccountSessionPolicy(
        (await readContext.account(actor.accountId)).data(), request.auth?.token
      );
    }
    return await queryManagedParticipantPickerReadModels(firestore, targetAccountId, {
      readContext,
    });
  };
}
