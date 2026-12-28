import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  QueryBookingChangeRequestReadModelsInputSchema,
  rejectSpoofedBookingChangeRequestReadInput,
  type QueryBookingChangeRequestReadModelsResult,
} from '@ski-academy/shared-domain';
import {
  BookingChangeRequestAdminReadForbiddenError,
  queryBookingChangeRequestReadModels,
} from './bookingChangeRequestReadModels';
import { requireAdministratorAccountSessionPolicy } from '../../security/administratorSession';
import { resolveCallableAdministratorActor } from './resolveCallableAdministrator';
import {
  readCallableAccountProfile,
  resolveCallableInstructorId,
} from './resolveCallableInstructorId';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryBookingChangeRequestReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryBookingChangeRequestReadModelsResult> => {
    const raw = request.data ?? {};
    rejectSpoofedBookingChangeRequestReadInput(raw);
    const input = parseReadModelCallableData(
      QueryBookingChangeRequestReadModelsInputSchema,
      raw
    );

    if (!request.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const parsedAccountId = AccountIdSchema.safeParse(request.auth.uid);
    if (!parsedAccountId.success) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const isAdminScope = input.scope === 'admin_open' || input.scope === 'admin_detail';

    const readContext = createReadModelRequestContext(firestore);
    try {
      const administratorActor = isAdminScope
        ? await resolveCallableAdministratorActor(firestore, request.auth.uid, readContext)
        : undefined;
      await requireLiveAccount(firestore, parsedAccountId.data, readContext);
      if (administratorActor) {
        requireAdministratorAccountSessionPolicy(
          (await readContext.account(administratorActor.accountId)).data(), request.auth?.token
        );
      }

      if (isAdminScope) {
        return await queryBookingChangeRequestReadModels(firestore, input, {
          accountId: parsedAccountId.data,
          administratorActor,
          readContext,
        });
      }

      let instructorId: ReturnType<typeof resolveCallableInstructorId> | undefined;
      if (input.scope === 'instructor_open') {
        const userSnap = await readContext.account(parsedAccountId.data);
        instructorId = resolveCallableInstructorId(
          readCallableAccountProfile(userSnap.data() as Record<string, unknown> | undefined)
        );
        if (!instructorId) {
          throw new HttpsError('permission-denied', 'This action is not permitted.');
        }
      }

      return await queryBookingChangeRequestReadModels(firestore, input, {
        accountId: parsedAccountId.data,
        instructorId,
        readContext,
      });
    } catch (error) {
      if (error instanceof BookingChangeRequestAdminReadForbiddenError) {
        throw new HttpsError('permission-denied', 'This action is not permitted.');
      }
      throw error;
    }
  };
}
