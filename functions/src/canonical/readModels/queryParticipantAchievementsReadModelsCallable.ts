import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  QueryParticipantAchievementsReadModelsInputSchema,
  rejectSpoofedParticipantAchievementsReadInput,
  type QueryParticipantAchievementsReadModelsResult,
} from '@ski-academy/shared-domain';
import {
  ParticipantAchievementsReadDeniedError,
  parseAchievementsReadAccountId,
  queryParticipantAchievementsReadModels,
} from './participantAchievementsReadModels';
import { parseAccount } from '../participantAccess/participantAccessStore';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryParticipantAchievementsReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryParticipantAchievementsReadModelsResult> => {
    const raw = request.data ?? {};
    rejectSpoofedParticipantAchievementsReadInput(raw);
    const input = parseReadModelCallableData(
      QueryParticipantAchievementsReadModelsInputSchema,
      raw
    );

    const accountId = parseAchievementsReadAccountId(request.auth?.uid);
    if (!accountId) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const readContext = createReadModelRequestContext(firestore);
    readContext.startManagementPageForAccount(accountId);
    const accountSnapshot = await readContext.accountRecord(accountId);
    const account = parseAccount(accountSnapshot.data() as Record<string, unknown> | undefined);
    if (!account || account.lifecycle.status !== 'active') {
      throw new HttpsError('permission-denied', 'This action is not permitted.');
    }

    try {
      await requireLiveAccount(firestore, accountId, readContext);
      return await queryParticipantAchievementsReadModels(firestore, input, {
        accountId,
        readContext,
      });
    } catch (error) {
      if (error instanceof ParticipantAchievementsReadDeniedError) {
        throw new HttpsError('permission-denied', 'This action is not permitted.');
      }
      throw error;
    }
  };
}
