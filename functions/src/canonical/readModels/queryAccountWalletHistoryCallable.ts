import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import { AccountIdSchema } from '@ski-academy/shared-domain';
import { AccountWalletHistoryInputSchema } from '@ski-academy/shared-domain';
import { parseAccount } from '../finance/financeStore';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';
import { queryAccountWalletHistory } from './accountWalletHistoryReadModel';

export function createQueryAccountWalletHistoryHandler(firestore: Firestore) {
  return async (request: CallableRequest<Record<string, unknown>>) => {
    const identity = AccountIdSchema.safeParse(request.auth?.uid);
    if (!identity.success) throw new HttpsError('unauthenticated', 'Authentication is required.');
    const input = parseReadModelCallableData(AccountWalletHistoryInputSchema, request.data);
    const accountId = identity.data;
    const snapshot = await firestore.collection('users').doc(accountId).get();
    const account = parseAccount(snapshot.data());
    if (!account || account.lifecycle.status !== 'active') {
      throw new HttpsError('permission-denied', 'This action is not permitted.');
    }
    await requireLiveAccount(firestore, accountId);
    return await queryAccountWalletHistory(firestore, accountId, input.cursor);
  };
}
