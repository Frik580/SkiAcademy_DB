import { useAuthStore } from '../auth/authStore';
import { useCallback } from 'react';
import { AggregateRevisionSchema } from '@ski-academy/shared-domain/canonical/primitives';
import {
  CourseEnrollmentIdSchema,
  CourseIdSchema,
  ParticipantIdSchema,
} from '@ski-academy/shared-domain/canonical/identifiers';
import { accountCommandActor } from '@ski-academy/shared-domain/canonical/commands/actors';
import { IdempotencyKeySchema } from '@ski-academy/shared-domain/canonical/commands/commandContext';
import { parseCommandResultPayload } from '@ski-academy/shared-domain/canonical/commands/commandResultPayloads';
import { type CommandEnvelope, type GuestCourseEnrollmentLinkCredential } from '@ski-academy/shared-domain';
import {
  executeAuthenticatedCanonicalCommand,
  executeGuestCanonicalCommand,
  previewAuthenticatedCommandIdentity,
  type ClientCallableCapability,
} from '../../lib/canonical/canonicalCommandClient';
import { mapCanonicalCommandResultError } from '../../lib/canonical/mapCanonicalCommandError';
import { runPostCreateRefresh } from '../../lib/canonical/runPostCreateRefresh';
import {
  queryCourseCatalogReadModels,
  queryCourseEnrollmentReadModels,
} from '../../lib/canonical/canonicalReadModelClient';
import type {
  AuthenticatedCourseEnrollmentCommandResult,
  AuthenticatedCourseEnrollmentInput,
  GuestCourseEnrollmentInput,
} from './courseEnrollmentContracts';
import {
  createGuestEnrollmentAttempt,
  deriveRequestCancellationIdempotencyKey,
  deriveWithdrawEnrollmentIdempotencyKey,
  resolveEnrollmentIdsForAuthenticatedCommand,
} from './deriveEnrollmentIds';
import { persistGuestCourseEnrollmentCredential } from './guestCourseEnrollmentCredentialStorage';
import { useCourseEnrollmentStore } from './courseEnrollmentStore';
import { refreshAccountCourseSessions } from './useAccountCourseSessionSync';
import { mergeCatalogRecords, mergeCourseEnrollmentRecords } from './courseEnrollmentViewModel';
import {
  loadGuestSingleCourseEnrollment,
  hydrateGuestCourseEnrollmentsFromStorage,
  reloadCourseCatalog,
} from './useCourseEnrollmentReadSync';
import {
  resolveCourseCancellationLifecycleFromStore,
  type CabinetCancellationCommandResult,
} from '../student-cabinet/cabinetCancellationOutcome';
import { resolveCabinetCancellationOutcome } from '../student-cabinet/resolveCabinetCancellationOutcome';

async function refetchPublicCourseCatalog(courseId?: string): Promise<void> {
  const { authGeneration } = useAuthStore.getState();
  const { catalogRequestGeneration } = useCourseEnrollmentStore.getState();
  const catalogResult = await queryCourseCatalogReadModels(
    courseId ? { scope: 'public', courseId: CourseIdSchema.parse(courseId) } : { scope: 'public' }
  );
  if (
    useAuthStore.getState().authGeneration !== authGeneration ||
    useCourseEnrollmentStore.getState().catalogRequestGeneration !== catalogRequestGeneration
  ) return;
  if (courseId && !catalogResult.items.some((item) => item.courseId === courseId)) {
    // The server no longer offers this course: a merge would keep the stale card.
    useCourseEnrollmentStore.setState((state) => ({
      catalogRecords: state.catalogRecords.filter((item) => item.courseId !== courseId),
      catalogByCourseId: new Map(
        [...state.catalogByCourseId].filter(([id]) => id !== courseId)
      ),
    }));
    return;
  }
  const mergedCatalog = mergeCatalogRecords(
    useCourseEnrollmentStore.getState().catalogByCourseId,
    catalogResult.items
  );
  useCourseEnrollmentStore.getState().mergeCatalog(mergedCatalog);
}

async function refetchAccountHotEnrollments(): Promise<void> {
  const state = useCourseEnrollmentStore.getState();
  const participantId = state.scopedParticipantId;
  const generation = state.loadGeneration;
  const [enrollmentResult] = await Promise.all([
    queryCourseEnrollmentReadModels({
      scope: 'account_hot',
      ...(participantId ? { selectedParticipantId: ParticipantIdSchema.parse(participantId) } : {}),
    }),
    reloadCourseCatalog().then(() => {
      if (useCourseEnrollmentStore.getState().catalogStatus === 'error') {
        throw new Error('Course catalog refresh failed.');
      }
    }),
    refreshAccountCourseSessions(true),
  ]);
  if (!participantId) {
    return;
  }
  const mergedEnrollments = mergeCourseEnrollmentRecords(
    useCourseEnrollmentStore.getState().items,
    enrollmentResult
  );
  useCourseEnrollmentStore.getState().applyScopedItems({
    participantId,
    generation,
    incoming: mergedEnrollments,
    mode: 'merge',
  });
}

async function refreshGuestEnrollmentSurfaces(input: {
  readonly courseId: string;
  readonly enrollmentId?: string;
}): Promise<void> {
  await refetchPublicCourseCatalog(input.courseId);
  if (input.enrollmentId) {
    try {
      await loadGuestSingleCourseEnrollment(input.enrollmentId);
      return;
    } catch {
      // Credential may belong to a concurrent tab; fall through to storage hydrate.
    }
  }
  await hydrateGuestCourseEnrollmentsFromStorage();
}

function resolveCreateEnrollmentOutcome(
  result: Awaited<ReturnType<typeof executeAuthenticatedCanonicalCommand>>
): AuthenticatedCourseEnrollmentCommandResult['outcome'] {
  if (result.status !== 'success') {
    return 'created';
  }
  const payload = parseCommandResultPayload('create_course_enrollments', result.payload ?? {});
  if (payload.success) {
    return payload.data.outcome;
  }
  // Older servers without outcome: treat as created so first-time UX stays intact.
  return 'created';
}

export function useCourseEnrollmentCommands(
  accountId: string | undefined,
  { deferGuestStatusRefresh = false }: { deferGuestStatusRefresh?: boolean } = {}
) {
  const createAuthenticatedEnrollment = useCallback(
    async (
      input: AuthenticatedCourseEnrollmentInput
    ): Promise<AuthenticatedCourseEnrollmentCommandResult> => {
      if (!accountId) {
        throw new Error('Authentication is required.');
      }
      const preview = previewAuthenticatedCommandIdentity(accountId, {
        kind: 'create_course_enrollments',
        context: {
          actor: accountCommandActor(accountId as never),
          exercisedCapability: input.exercisedCapability,
          idempotencyKey: input.identity.idempotencyKey,
          correlationId: 'correlation_preview' as never,
          source: 'client_callable',
        },
        intent: {
          courseId: CourseIdSchema.parse(input.courseId),
          participantIds: input.participantIds.map((id) => ParticipantIdSchema.parse(id)),
        },
      });
      const enrollmentIds = resolveEnrollmentIdsForAuthenticatedCommand({
        commandId: preview.commandKey,
        participantIds: input.participantIds,
      });
      const result = await executeAuthenticatedCanonicalCommand(accountId, {
        kind: 'create_course_enrollments',
        intent: {
          courseId: CourseIdSchema.parse(input.courseId),
          participantIds: input.participantIds.map((id) => ParticipantIdSchema.parse(id)),
          enrollmentIds: [...enrollmentIds],
        },
        idempotencyKey: input.identity.idempotencyKey,
        exercisedCapability: input.exercisedCapability,
      });
      const error = mapCanonicalCommandResultError(result);
      if (error) throw error;
      const outcome = resolveCreateEnrollmentOutcome(result);
      const refresh = await runPostCreateRefresh(
        refetchAccountHotEnrollments,
        'course_enrollment_created_refresh_failed'
      );
      return { outcome, ...refresh };
    },
    [accountId]
  );

  const createGuestEnrollment = useCallback(
    async (input: GuestCourseEnrollmentInput): Promise<GuestCourseEnrollmentLinkCredential> => {
      try {
        const result = await executeGuestCanonicalCommand({
          kind: 'create_course_enrollments',
          intent: {
            courseId: CourseIdSchema.parse(input.courseId),
            participantIds: [ParticipantIdSchema.parse(input.participantId)],
            enrollmentIds: [CourseEnrollmentIdSchema.parse(input.enrollmentId)],
            ...(input.guestParticipantProof ? { guestParticipantProof: input.guestParticipantProof } : {}),
            ...(input.guestComment === undefined ? {} : { guestComment: input.guestComment }),
          },
          idempotencyKey: input.identity.idempotencyKey,
          guestParticipantDisplayName: input.guestDisplayName,
          guestPhone: input.guestPhone,
          guestEmail: input.guestEmail,
          guestParticipantSkillLevel: input.guestSkillLevel,
          guestParticipantDiscipline: input.guestDiscipline,
          guestParticipantAgeYears: input.guestAgeYears,
          ...(input.notificationLocale ? { notificationLocale: input.notificationLocale } : {}),
        });
        const error = mapCanonicalCommandResultError(result);
        if (error) throw error;
        if (result.status !== 'success') {
          throw new Error('Guest course enrollment did not succeed.');
        }
        const payload = parseCommandResultPayload(
          'create_course_enrollments',
          result.payload ?? { outcome: 'created' }
        );
        if (!payload.success) {
          throw new Error('Guest course enrollment payload was invalid.');
        }
        const credential = payload.data.guestLinkCredentials?.[0];
        if (!credential) {
          throw new Error('Guest course enrollment credential was not returned.');
        }
        persistGuestCourseEnrollmentCredential(credential);
        if (deferGuestStatusRefresh) {
          void refetchPublicCourseCatalog(input.courseId).catch(() => undefined);
        } else {
          await refreshGuestEnrollmentSurfaces({
            courseId: input.courseId,
            enrollmentId: credential.enrollmentId,
          }).catch(() => undefined);
        }
        return credential;
      } catch (error) {
        await refreshGuestEnrollmentSurfaces({
          courseId: input.courseId,
          enrollmentId: input.enrollmentId,
        }).catch(() => undefined);
        throw error;
      }
    },
    [deferGuestStatusRefresh]
  );

  const completeGuestParticipantProfile = useCallback(
    async (input: {
      readonly enrollmentId: string;
      readonly ageYears: number;
      readonly skillLevel: string;
      readonly guestCredential: GuestCourseEnrollmentLinkCredential;
      readonly guestParticipantProof?: CommandEnvelope<'create_course_enrollments'>['intent']['guestParticipantProof'];
    }): Promise<void> => {
      const idempotencyKey = IdempotencyKeySchema.parse(
        `complete-guest-profile:${input.enrollmentId}`
      );
      const result = await executeGuestCanonicalCommand({
        kind: 'complete_guest_participant_profile',
        intent: {
          courseEnrollmentId: CourseEnrollmentIdSchema.parse(input.enrollmentId),
          ageYears: input.ageYears,
          skillLevel: input.skillLevel,
          ...(input.guestParticipantProof ? { guestParticipantProof: input.guestParticipantProof } : {}),
        },
        idempotencyKey,
        guestActionNonce: input.guestCredential.nonce,
        guestActionSignature: input.guestCredential.signature,
      });
      const error = mapCanonicalCommandResultError(result);
      if (error) throw error;
      await loadGuestSingleCourseEnrollment(input.enrollmentId).catch(() => undefined);
    },
    []
  );

  const withdrawEnrollment = useCallback(
    async (input: {
      readonly enrollmentId: string;
      readonly expectedRevision: number;
      readonly idempotencyKey: string;
      readonly exercisedCapability: ClientCallableCapability;
      readonly guestCredential?: GuestCourseEnrollmentLinkCredential;
    }): Promise<void> => {
      if (input.guestCredential) {
        const result = await executeGuestCanonicalCommand({
          kind: 'withdraw_course_enrollment',
          intent: {
            courseEnrollmentId: CourseEnrollmentIdSchema.parse(input.enrollmentId),
          },
          idempotencyKey: input.idempotencyKey as never,
          expectedRevision: AggregateRevisionSchema.parse(input.expectedRevision),
          guestActionNonce: input.guestCredential.nonce,
          guestActionSignature: input.guestCredential.signature,
        });
        const error = mapCanonicalCommandResultError(result);
        if (error) throw error;
        return;
      }
      if (!accountId) {
        throw new Error('Authentication is required.');
      }
      const result = await executeAuthenticatedCanonicalCommand(accountId, {
        kind: 'withdraw_course_enrollment',
        intent: {
          courseEnrollmentId: CourseEnrollmentIdSchema.parse(input.enrollmentId),
        },
        idempotencyKey: input.idempotencyKey as never,
        expectedRevision: AggregateRevisionSchema.parse(input.expectedRevision),
        exercisedCapability: input.exercisedCapability,
      });
      const error = mapCanonicalCommandResultError(result);
      if (error) throw error;
      await refetchAccountHotEnrollments();
    },
    [accountId]
  );

  const requestCancellation = useCallback(
    async (input: {
      readonly enrollmentId: string;
      readonly expectedRevision: number;
      readonly idempotencyKey: string;
      readonly exercisedCapability: ClientCallableCapability;
      readonly guestCredential?: GuestCourseEnrollmentLinkCredential;
    }): Promise<CabinetCancellationCommandResult> => {
      if (input.guestCredential) {
        if (!input.guestCredential.cancellationCredential) {
          throw new Error('Guest cancellation credential is unavailable.');
        }
        const result = await executeGuestCanonicalCommand({
          kind: 'request_course_enrollment_cancellation',
          intent: {
            courseEnrollmentId: CourseEnrollmentIdSchema.parse(input.enrollmentId),
          },
          idempotencyKey: input.idempotencyKey as never,
          expectedRevision: AggregateRevisionSchema.parse(input.expectedRevision),
          guestActionNonce: input.guestCredential.cancellationCredential.nonce,
          guestActionSignature: input.guestCredential.cancellationCredential.signature,
        });
        const error = mapCanonicalCommandResultError(result);
        if (error) throw error;
        return resolveCabinetCancellationOutcome({
          entityKind: 'course',
          entityId: input.enrollmentId,
          nextRevision: input.expectedRevision + 1,
          commandResult:
            result.status === 'success' ? result : { status: 'success', payload: undefined },
          refresh: async () => undefined,
          readLifecycleFromStore: () =>
            resolveCourseCancellationLifecycleFromStore(
              input.enrollmentId,
              useCourseEnrollmentStore.getState().items
            ),
        });
      }
      if (!accountId) {
        throw new Error('Authentication is required.');
      }
      const result = await executeAuthenticatedCanonicalCommand(accountId, {
        kind: 'request_course_enrollment_cancellation',
        intent: {
          courseEnrollmentId: CourseEnrollmentIdSchema.parse(input.enrollmentId),
        },
        idempotencyKey: input.idempotencyKey as never,
        expectedRevision: AggregateRevisionSchema.parse(input.expectedRevision),
        exercisedCapability: input.exercisedCapability,
      });
      const error = mapCanonicalCommandResultError(result);
      if (error) throw error;
      return resolveCabinetCancellationOutcome({
        entityKind: 'course',
        entityId: input.enrollmentId,
        nextRevision: input.expectedRevision + 1,
        commandResult:
          result.status === 'success' ? result : { status: 'success', payload: undefined },
        refresh: refetchAccountHotEnrollments,
        readLifecycleFromStore: () =>
          resolveCourseCancellationLifecycleFromStore(
            input.enrollmentId,
            useCourseEnrollmentStore.getState().items
          ),
      });
    },
    [accountId]
  );

  return {
    createAuthenticatedEnrollment,
    createGuestEnrollment,
    completeGuestParticipantProfile,
    withdrawEnrollment,
    requestCancellation,
    refetchAccountHotEnrollments: accountId ? () => refetchAccountHotEnrollments() : undefined,
  };
}

export {
  createGuestEnrollmentAttempt,
  deriveRequestCancellationIdempotencyKey,
  deriveWithdrawEnrollmentIdempotencyKey,
};
