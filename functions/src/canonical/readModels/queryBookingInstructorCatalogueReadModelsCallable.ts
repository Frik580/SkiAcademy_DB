import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryBookingInstructorCatalogueReadModelsInputSchema,
  type QueryBookingInstructorCatalogueReadModelsResult,
} from '@ski-academy/shared-domain';
import { requireLiveAccount } from '../scope/liveAccount';
import { queryBookingInstructorCatalogueReadModels } from './bookingInstructorCatalogueReadModels';
import { parseReadModelCallableData } from './readModelScope';

export function createQueryBookingInstructorCatalogueReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryBookingInstructorCatalogueReadModelsResult> => {
    parseReadModelCallableData(QueryBookingInstructorCatalogueReadModelsInputSchema, request.data);

    if (!request.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }
    const parsedAccountId = AccountIdSchema.safeParse(request.auth.uid);
    if (!parsedAccountId.success) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    await requireLiveAccount(firestore, parsedAccountId.data);
    return await queryBookingInstructorCatalogueReadModels(firestore);
  };
}
