import { requireAdministratorAccountSessionPolicy } from '../../security/administratorSession';
import { resolveCallableAdministratorActor } from './resolveCallableAdministrator';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import {
  QueryParticipantProgressReadModelsInputSchema,
  rejectSpoofedParticipantProgressReadInput,
  type QueryParticipantProgressReadModelsResult,
} from '@ski-academy/shared-domain';
import {
  ParticipantProgressReadDeniedError,
  parseProgressReadAccountId,
  queryParticipantProgressReadModels,
} from './participantProgressReadModels';
import {
  readCallableAccountProfile,
  resolveCallableInstructorId,
} from './resolveCallableInstructorId';
import { parseAccount } from '../participantAccess/participantAccessStore';
import { createReadModelRequestContext } from './readModelRequestContext';
import { parseReadModelCallableData } from './readModelScope';
import { requireLiveAccount } from '../scope/liveAccount';

export function createQueryParticipantProgressReadModelsHandler(firestore: Firestore) {
  return async (
    request: CallableRequest<Record<string, unknown>>
  ): Promise<QueryParticipantProgressReadModelsResult> => {
    const { participantProgressContract, ...raw } = request.data ?? {};
    rejectSpoofedParticipantProgressReadInput(raw);
    const input = parseReadModelCallableData(
      QueryParticipantProgressReadModelsInputSchema,
      raw
    );

    const accountId = parseProgressReadAccountId(request.auth?.uid);
    if (!accountId) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }

    const accountSnapshot = await firestore.collection('users').doc(accountId).get();
    const account = parseAccount(accountSnapshot.data() as Record<string, unknown> | undefined);
    if (!account || account.lifecycle.status !== 'active') {
      throw new HttpsError('permission-denied', 'This action is not permitted.');
    }

    try {
      const liveContext = createReadModelRequestContext(firestore);
      const administratorActor =
        input.scope === 'admin'
          ? await resolveCallableAdministratorActor(firestore, request.auth?.uid, liveContext)
          : undefined;
      await requireLiveAccount(firestore, accountId);
      if (administratorActor) {
        requireAdministratorAccountSessionPolicy(
          (await liveContext.account(administratorActor.accountId)).data(), request.auth?.token
        );
      }
      const readContext = createReadModelRequestContext(firestore);

      let instructorId: ReturnType<typeof resolveCallableInstructorId> | undefined;
      if (input.scope === 'instructor') {
        instructorId = resolveCallableInstructorId(
          readCallableAccountProfile(accountSnapshot.data() as Record<string, unknown> | undefined)
        );
        if (!instructorId) {
          throw new HttpsError('permission-denied', 'This action is not permitted.');
        }
      }

      const result = await queryParticipantProgressReadModels(firestore, input, {
        accountId,
        instructorId,
        administratorActor,
        readContext,
      });
      // Negotiate optional fields for deployed clients with strict schemas.
      return {
        ...result,
        items: result.items.map((item) => {
          const projected = { ...item };
          if (participantProgressContract !== 3) delete projected.skillCommentAttribution;
          if (participantProgressContract !== 2 && participantProgressContract !== 3)
            delete projected.levelState;
          return projected;
        }),
      };
    } catch (error) {
      if (error instanceof ParticipantProgressReadDeniedError) {
        throw new HttpsError('permission-denied', 'This action is not permitted.');
      }
      throw error;
    }
  };
}
