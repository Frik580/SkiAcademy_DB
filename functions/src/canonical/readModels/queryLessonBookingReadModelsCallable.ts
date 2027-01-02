import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryLessonBookingReadModelsInputSchema,
  type QueryLessonBookingReadModelsResult,
  type ReadModelAdministratorActor,
} from '@ski-academy/shared-domain';
import {
  InvalidLessonBookingReadCursorError,
  queryLessonBookingReadModels,
} from './lessonBookingReadModels';
import { readGuestActionTokenSecret } from '../commands/guestActionTokenSecret';
import {
  readCallableAccountProfile,
  resolveCallableInstructorId,
} from './resolveCallableInstructorId';
import { requireAdministratorAccountSessionPolicy } from '../../security/administratorSession';
import { resolveCallableAdministratorActor } from './resolveCallableAdministrator';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseAccount } from '../participantAccess/participantAccessStore';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryLessonBookingReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryLessonBookingReadModelsResult> => {
    const input = parseReadModelCallableData(
      QueryLessonBookingReadModelsInputSchema,
      request.data
    );

    const isAdminScope =
      input.scope === 'admin_hot' ||
      input.scope === 'admin_pending_guest' ||
      input.scope === 'admin_history' ||
      input.scope === 'admin_outcome_totals' ||
      input.scope === 'admin_detail';
    const isAuthenticatedScope =
      input.scope === 'account_hot' ||
      input.scope === 'account_history' ||
      input.scope === 'account_calendar_month' ||
      input.scope === 'instructor_hot' ||
      input.scope === 'instructor_history';

    let accountId: ReturnType<typeof AccountIdSchema.parse> | undefined;
    let instructorId: ReturnType<typeof resolveCallableInstructorId> | undefined;
    let administratorActor: ReadModelAdministratorActor | undefined;
    const readContext = createReadModelRequestContext(firestore);

    try {
      if (isAdminScope) {
        administratorActor = await resolveCallableAdministratorActor(
          firestore,
          request.auth?.uid,
          readContext
        );
      }

      if (isAuthenticatedScope) {
        if (!request.auth?.uid) {
          throw new HttpsError('unauthenticated', 'Authentication is required.');
        }
        const parsedAccountId = AccountIdSchema.safeParse(request.auth.uid);
        if (!parsedAccountId.success) {
          throw new HttpsError('unauthenticated', 'Authentication is required.');
        }
        accountId = parsedAccountId.data;
        if (input.scope === 'account_hot' || input.scope === 'account_history') {
          readContext.startActiveManagementForAccount(accountId);
        }
      }

      const principalId = accountId ?? administratorActor?.accountId;
      if (principalId) await requireLiveAccount(firestore, principalId, readContext);
      if (administratorActor) {
        requireAdministratorAccountSessionPolicy(
          (await readContext.account(administratorActor.accountId)).data(), request.auth?.token
        );
      }

      if (isAuthenticatedScope && accountId) {
        const userSnap = await readContext.account(accountId);
        const profileData = userSnap.data() as Record<string, unknown> | undefined;
        const account = parseAccount(profileData);
        if (!account || account.lifecycle.status !== 'active') {
          throw new HttpsError('permission-denied', 'This action is not permitted.');
        }
        if (input.scope === 'instructor_hot' || input.scope === 'instructor_history') {
          instructorId = resolveCallableInstructorId(readCallableAccountProfile(profileData));
          if (!instructorId) {
            throw new HttpsError('permission-denied', 'This action is not permitted.');
          }
        }
      }

      return await queryLessonBookingReadModels(firestore, input, {
        accountId,
        instructorId,
        administratorActor,
        guestActionSecret: readGuestActionTokenSecret(),
        readContext,
      });
    } catch (error) {
      if (error instanceof InvalidLessonBookingReadCursorError) {
        throw new HttpsError('invalid-argument', 'The cursor is invalid.');
      }
      throw error;
    }
  };
}
