import { type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  QueryAdminPlannerReadModelsInputSchema,
  type QueryAdminPlannerReadModelsResult,
} from '@ski-academy/shared-domain';
import { queryAdminPlannerReadModels } from './adminPlannerReadModels';
import { resolveAdministratorCanonicalRead } from './resolveAdministratorCanonicalRead';
import { parseReadModelCallableData } from './readModelScope';

export function createQueryAdminPlannerReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryAdminPlannerReadModelsResult> => {
    const input = parseReadModelCallableData(QueryAdminPlannerReadModelsInputSchema, request.data);
    const { actor } = await resolveAdministratorCanonicalRead(
      firestore,
      request.auth?.uid,
      request.auth?.token ?? null
    );
    return await queryAdminPlannerReadModels(firestore, actor, input);
  };
}
