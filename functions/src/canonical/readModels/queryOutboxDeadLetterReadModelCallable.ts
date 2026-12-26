import { type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  QueryOutboxDeadLetterReadModelInputSchema,
  type QueryOutboxDeadLetterReadModelResult,
} from '@ski-academy/shared-domain';
import { queryOutboxDeadLetterReadModel } from './outboxDeadLetterReadModels';
import { resolveAdministratorCanonicalRead } from './resolveAdministratorCanonicalRead';
import { parseReadModelCallableData } from './readModelScope';

export function createQueryOutboxDeadLetterReadModelHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryOutboxDeadLetterReadModelResult> => {
    parseReadModelCallableData(QueryOutboxDeadLetterReadModelInputSchema, request.data);
    await resolveAdministratorCanonicalRead(
      firestore,
      request.auth?.uid,
      request.auth?.token ?? null
    );
    return await queryOutboxDeadLetterReadModel(firestore);
  };
}
