import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryCourseCatalogReadModelsInputSchema,
  type QueryCourseCatalogReadModelsResult,
} from '@ski-academy/shared-domain';
import { queryCourseCatalogReadModels } from './courseCatalogReadModels';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryCourseCatalogReadModelsHandler(
  firestore: Firestore,
  pageSecret?: string
) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryCourseCatalogReadModelsResult> => {
    const input = parseReadModelCallableData(QueryCourseCatalogReadModelsInputSchema, request.data);

    const resolvesProductPrincipal =
      !!request.auth?.uid || input.scope === 'authenticated' || input.scope === 'product';
    let accountId: ReturnType<typeof AccountIdSchema.parse> | undefined;
    if (resolvesProductPrincipal) {
      if (!request.auth?.uid) {
        throw new HttpsError('unauthenticated', 'Authentication is required.');
      }
      const parsedAccountId = AccountIdSchema.safeParse(request.auth.uid);
      if (!parsedAccountId.success) {
        throw new HttpsError('unauthenticated', 'Authentication is required.');
      }
      accountId = parsedAccountId.data;
    }

    if (accountId) await requireLiveAccount(firestore, accountId);
    const readContext = createReadModelRequestContext(firestore);
    const result = await queryCourseCatalogReadModels(firestore, input, {
      readContext,
      pageSecret,
      principalId: accountId,
    });
    // A page scan can outlast an Account change, so the authority is checked again.
    if (input.page && accountId) await requireLiveAccount(firestore, accountId);
    return result;
  };
}
