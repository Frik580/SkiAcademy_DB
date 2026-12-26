import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  QueryAdminIdentityReadModelsInputSchema,
  type QueryAdminIdentityReadModelsResult,
} from '@ski-academy/shared-domain';
import {
  InvalidAdminIdentityReadCursorError,
  queryAdminIdentityReadModels,
} from './adminIdentityReadModels';
import { resolveCallableAdministratorActor } from './resolveCallableAdministrator';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';

export function createQueryAdminIdentityReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryAdminIdentityReadModelsResult> => {
    const input = parseReadModelCallableData(
      QueryAdminIdentityReadModelsInputSchema,
      request.data
    );

    try {
      const readContext = createReadModelRequestContext(firestore);
      const actor = await resolveCallableAdministratorActor(
        firestore,
        request.auth?.uid,
        readContext,
        request.auth?.token ?? null
      );
      return await queryAdminIdentityReadModels(firestore, actor, input, { readContext });
    } catch (error) {
      if (error instanceof InvalidAdminIdentityReadCursorError) {
        throw new HttpsError('invalid-argument', 'The cursor is invalid.');
      }
      throw error;
    }
  };
}
