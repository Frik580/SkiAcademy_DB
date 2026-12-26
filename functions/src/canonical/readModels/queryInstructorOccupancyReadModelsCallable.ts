import { type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryInstructorOccupancyReadModelsInputSchema,
  type QueryInstructorOccupancyReadModelsResult,
} from '@ski-academy/shared-domain';
import { queryInstructorOccupancyReadModels } from './instructorOccupancyReadModels';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryInstructorOccupancyReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryInstructorOccupancyReadModelsResult> => {
    const input = parseReadModelCallableData(
      QueryInstructorOccupancyReadModelsInputSchema,
      request.data
    );

    const parsedAccountId = AccountIdSchema.safeParse(request.auth?.uid);
    if (parsedAccountId.success) await requireLiveAccount(firestore, parsedAccountId.data);
    const readContext = createReadModelRequestContext(firestore);
    return await queryInstructorOccupancyReadModels(firestore, input, { readContext });
  };
}
