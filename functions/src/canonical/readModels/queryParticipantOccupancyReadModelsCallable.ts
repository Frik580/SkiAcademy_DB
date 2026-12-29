import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryParticipantOccupancyReadModelsInputSchema,
  type QueryParticipantOccupancyReadModelsResult,
} from '@ski-academy/shared-domain';
import { queryParticipantOccupancyReadModels } from './participantOccupancyReadModels';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryParticipantOccupancyReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryParticipantOccupancyReadModelsResult> => {
    const input = parseReadModelCallableData(
      QueryParticipantOccupancyReadModelsInputSchema,
      request.data
    );

    if (!request.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const parsedAccountId = AccountIdSchema.safeParse(request.auth.uid);
    if (!parsedAccountId.success) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const readContext = createReadModelRequestContext(firestore);
    await requireLiveAccount(firestore, parsedAccountId.data, readContext);
    return await queryParticipantOccupancyReadModels(firestore, parsedAccountId.data, input, {
      readContext,
    });
  };
}
