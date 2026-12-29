import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryCourseEnrollmentReadModelsInputSchema,
  type QueryCourseEnrollmentReadModelsResult,
} from '@ski-academy/shared-domain';
import {
  InvalidCourseEnrollmentReadCursorError,
  queryCourseEnrollmentReadModels,
} from './courseEnrollmentReadModels';
import { readGuestActionTokenSecret } from '../commands/guestActionTokenSecret';
import {
  readCallableAccountProfile,
  resolveCallableInstructorId,
} from './resolveCallableInstructorId';
import { ReadModelAccessDeniedError } from './readModelAccessDenied';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryCourseEnrollmentReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryCourseEnrollmentReadModelsResult> => {
    const input = parseReadModelCallableData(
      QueryCourseEnrollmentReadModelsInputSchema,
      request.data
    );

    const isAuthenticatedScope =
      input.scope === 'account_hot' ||
      input.scope === 'account_history' ||
      input.scope === 'instructor_roster';

    let accountId: ReturnType<typeof AccountIdSchema.parse> | undefined;
    let instructorId: ReturnType<typeof resolveCallableInstructorId> | undefined;

    try {
      if (isAuthenticatedScope) {
        if (!request.auth?.uid) {
          throw new HttpsError('unauthenticated', 'Authentication is required.');
        }
        const parsedAccountId = AccountIdSchema.safeParse(request.auth.uid);
        if (!parsedAccountId.success) {
          throw new HttpsError('unauthenticated', 'Authentication is required.');
        }
        accountId = parsedAccountId.data;
      }

      const readContext = createReadModelRequestContext(firestore);
      if (accountId && input.scope === 'account_hot' && !input.selectedParticipantId) {
        readContext.startActiveManagementForAccount(accountId);
      }
      if (accountId) await requireLiveAccount(firestore, accountId, readContext);

      if (input.scope === 'instructor_roster' && accountId) {
        const userSnap = await readContext.account(accountId);
        instructorId = resolveCallableInstructorId(
          readCallableAccountProfile(userSnap.data() as Record<string, unknown> | undefined)
        );
        if (!instructorId) {
          throw new HttpsError('permission-denied', 'This action is not permitted.');
        }
      }

      return await queryCourseEnrollmentReadModels(firestore, input, {
        accountId,
        instructorId,
        guestActionSecret: readGuestActionTokenSecret(),
        readContext,
      });
    } catch (error) {
      if (error instanceof InvalidCourseEnrollmentReadCursorError) {
        throw new HttpsError('invalid-argument', 'The cursor is invalid for this query.');
      }
      if (error instanceof ReadModelAccessDeniedError) {
        throw new HttpsError('permission-denied', 'This action is not permitted.');
      }
      throw error;
    }
  };
}
