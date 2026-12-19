import { assertResortOperatingHours } from '../settings/resortOperatingHours';
import {
  AggregateRevisionSchema,
  GuestContactSchema,
  canonicalScopeFields,
  LIVE_CANONICAL_EXECUTION_SCOPE,
  CanonicalCommandError,
  CANONICAL_COLLECTIONS,
  CourseEnrollmentSchema,
  KztMinorUnitsSchema,
  PaymentSchema,
  accountActorRef,
  applyExternalPaymentFunding,
  assertExpectedRevision,
  assertUniqueEnrollmentParticipantIds,
  buildCourseSeatClaimIdentity,
  buildParticipantCourseDayEnrollmentClaimIdentity,
  commandSuccessResult,
  courseEnrollmentSeatOccurrenceId,
  debitWalletBalance,
  participantBlockIdFromDirection,
  isCourseOperationalForEnrollment,
  courseSeatClaimInterval,
  createGuestActionTokenNonce,
  GUEST_ACTION_TOKEN_VERSION,
  guestActorRef,
  guestSubjectIdFromCourseEnrollmentId,
  isGuestReservationPrivateCreateKey,
  signGuestCourseEnrollmentActionCredential,
  type GuestCourseEnrollmentLinkCredential,
  isCourseEnrollmentAllowedBeforeStart,
  isPaymentFullyFundedForService,
  isTerminalCourseEnrollmentLifecycle,
  monetaryEventIdFromCourseEnrollmentInitialCharge,
  nextAggregateRevision,
  paymentEffectFromProjectionChange,
  paymentIdFromCourseEnrollmentId,
  parseCommandResultPayload,
  resolveCommandIdempotencyIdentity,
  resolveCreateCourseEnrollmentIds,
  resolveGuestCourseReservationExpiresAt,
  sortedCourseDays,
  timestampFromDate,
  type CommandEnvelope,
  type CommandExecutionEnvironment,
  type CommandResult,
  type Course,
  type CourseDay,
  type CourseEnrollment,
  type CanonicalTimestamp,
  type KztMinorUnits,
  type MonetaryEvent,
  type Payment,
  type PaymentAccountingFields,
  type PaymentAccountingProjection,
  type Wallet,
  notificationLocaleFromTransportMetadata,
} from '@ski-academy/shared-domain';
import type { CommandHandlerMap } from '../commands/canonicalCommands';
import { courseCatalogContentPath, parseCourseCatalogContent } from './courseCatalogContentStore';
import {
  executeAuthoritativeIdempotentCanonicalCommand,
  type AuthoritativeIdempotentCanonicalCommandHandler,
} from '../commands/idempotentCommandExecution';
import {
  commitGuestReservationAdmission,
  readAndPlanGuestReservationAdmission,
  type GuestReservationAdmissionPlan,
  type GuestReservationAdmissionPolicy,
} from '../commands/guestReservationAdmission';
import { mapFinanceDomainError } from '../finance/financeAuthorization';
import {
  guestContactDetailsFromCommand,
  guestContactPath,
} from '../guestContact/guestContactStore';
import {
  FINANCE_PLANNING_ESTIMATES,
  accountPath,
  initialWallet,
  mergeWalletBalance,
  monetaryEventPath,
  parseAccount,
  parsePayment,
  parseWallet,
  paymentPath,
  walletPath,
} from '../finance/financeStore';
import { toFirestoreWritePayload as financeToFirestoreWritePayload } from '../finance/financeStore';
import {
  parseParticipant,
  parseParticipantBlock,
  parseParticipantManagement,
  participantBlockPath,
  participantManagementPath,
  participantPath,
  PARTICIPANT_ACCESS_PLANNING_ESTIMATES,
} from '../participantAccess/participantAccessStore';
import {
  buildParticipantAccessTopology,
  evaluateNewServiceBlocked,
  requireAccountActor,
} from '../participantAccess/participantAccessAuthorization';
import {
  commitAcquireActiveCourseEnrollmentGuard,
  readAndPlanAcquireActiveCourseEnrollmentGuard,
} from '../resourceClaims/uniquenessGuards';
import {
  commitResourceClaimBatch,
  planResourceClaimBatch,
  readAndPlanAcquireResourceClaim,
  registerResourceClaimPlanInGuardOverlay,
  type InTransactionGuardOverlay,
  type ResourceClaimOperationPlan,
} from '../resourceClaims/resourceClaimEngine';
import {
  courseDaysCollectionPath,
  coursePath,
  parseCourse,
  parseCourseDays,
  toFirestoreWritePayload as courseToFirestoreWritePayload,
  COURSE_PLANNING_ESTIMATES,
} from './courseStore';
import {
  assertAdminEnrollmentUnderpaymentReason,
  assertEnrollmentPartyCapability,
  assertManagedParticipantRecord,
  resolveCourseEnrollmentCreationAuthorization,
  resolveManagedEnrollmentAuthorization,
  type CourseEnrollmentCreationAuthorization,
} from './courseEnrollmentAuthorization';
import { assertTestMutableSubjectScope } from '../testSessions/assertTestMutableResourceScope';
import { assertPayerAccountAuthority } from '../testSessions/persistentTestAccountAuthority';
import {
  assertGuestActorMatchesEnrollment,
  assertGuestCourseEnrollmentRequestContext,
  resolveGuestParticipantProfileForCourseEnrollment,
} from './guestCourseEnrollmentAuthorization';
import {
  assertGuestParticipantReuseProof,
  courseEnrollmentCreatedGuestParticipant,
  rejectGuestParticipantProof,
} from '../participantAccess/guestParticipantOwnership';
import { buildCreateCourseEnrollmentsAuditPlan } from './courseEnrollmentAudit';
import { verifyGuestCourseEnrollmentActionCredentialPartsAuthoritative } from '../bookings/guestCredentialVerification';
import type { GuestCourseEnrollmentCommandEnvironment } from './guestCourseEnrollmentLifecycle';
import {
  COURSE_ENROLLMENT_PLANNING_ESTIMATES,
  courseEnrollmentPath,
  parseCourseEnrollment,
  toFirestoreWritePayload as enrollmentToFirestoreWritePayload,
} from './courseEnrollmentStore';

interface CommandMetadata {
  readonly commandId: ReturnType<typeof resolveCommandIdempotencyIdentity>['commandKey'];
  readonly correlationId: CommandEnvelope['context']['correlationId'];
}

interface PlannedParticipantEnrollment {
  readonly participantId: CourseEnrollment['participantId'];
  readonly enrollmentId: CourseEnrollment['enrollmentId'];
  readonly paymentId: ReturnType<typeof paymentIdFromCourseEnrollmentId>;
  readonly authorization: CourseEnrollmentCreationAuthorization;
  readonly paymentProjection: PaymentAccountingProjection;
  readonly guardPlan?: Awaited<ReturnType<typeof readAndPlanAcquireActiveCourseEnrollmentGuard>>;
  readonly seatClaimPlan?: ResourceClaimOperationPlan;
  readonly dayClaimPlans: readonly ResourceClaimOperationPlan[];
  readonly alreadyApplied: boolean;
  readonly shouldCreateGuestParticipant?: boolean;
  readonly guestParticipantProfile?: import('@ski-academy/shared-domain').GuestCourseParticipantProfileFromTransport;
  readonly guestParticipantToUpdate?: import('@ski-academy/shared-domain').Participant;
}

function guestCourseCredential(input: {
  readonly enrollmentId: CourseEnrollment['enrollmentId'];
  readonly secret: string;
  readonly linkExpiresAt: CanonicalTimestamp;
  readonly cancellationExpiresAt?: CanonicalTimestamp;
  readonly verifiedReusedParticipantId?: CourseEnrollment['participantId'];
}): GuestCourseEnrollmentLinkCredential {
  const guestSubjectId = guestSubjectIdFromCourseEnrollmentId(input.enrollmentId);
  const nonce = createGuestActionTokenNonce();
  const signature = signGuestCourseEnrollmentActionCredential(input.secret, {
    version: GUEST_ACTION_TOKEN_VERSION,
    subjectKind: 'course_enrollment',
    enrollmentId: input.enrollmentId,
    guestSubjectId,
    purpose: 'link_guest_course_enrollment',
    expiresAt: input.linkExpiresAt,
    nonce,
  });
  const cancellationNonce = input.cancellationExpiresAt ? createGuestActionTokenNonce() : undefined;
  const participantReadNonce = input.verifiedReusedParticipantId ? createGuestActionTokenNonce() : undefined;
  return {
    enrollmentId: input.enrollmentId,
    guestSubjectId,
    nonce,
    signature,
    expiresAt: input.linkExpiresAt,
    ...(participantReadNonce && input.verifiedReusedParticipantId
      ? {
          participantReadCredential: {
            nonce: participantReadNonce,
            signature: signGuestCourseEnrollmentActionCredential(input.secret, {
              version: GUEST_ACTION_TOKEN_VERSION,
              subjectKind: 'course_enrollment',
              enrollmentId: input.enrollmentId,
              guestSubjectId,
              participantId: input.verifiedReusedParticipantId,
              purpose: 'read_verified_guest_course_participant',
              expiresAt: input.linkExpiresAt,
              nonce: participantReadNonce,
            }),
            expiresAt: input.linkExpiresAt,
          },
        }
      : {}),
    ...(input.cancellationExpiresAt && cancellationNonce
      ? {
          cancellationCredential: {
            nonce: cancellationNonce,
            signature: signGuestCourseEnrollmentActionCredential(input.secret, {
              version: GUEST_ACTION_TOKEN_VERSION,
              subjectKind: 'course_enrollment',
              enrollmentId: input.enrollmentId,
              guestSubjectId,
              purpose: 'cancel_pending_reservation',
              expiresAt: input.cancellationExpiresAt,
              nonce: cancellationNonce,
            }),
            expiresAt: input.cancellationExpiresAt,
          },
        }
      : {}),
  };
}

function assertEquivalentExistingCourseEnrollment(input: {
  readonly envelope: CommandEnvelope<'create_course_enrollments'>;
  readonly enrollment: CourseEnrollment;
  readonly payment: Payment;
  readonly courseId: Course['courseId'];
  readonly participantId: CourseEnrollment['participantId'];
  readonly enrollmentId: CourseEnrollment['enrollmentId'];
  readonly paymentId: Payment['paymentId'];
  readonly mode: CourseEnrollmentCreationAuthorization['mode'];
}): void {
  if (
    input.enrollment.courseId !== input.courseId ||
    input.enrollment.participantId !== input.participantId ||
    input.enrollment.enrollmentId !== input.enrollmentId ||
    input.enrollment.paymentId !== input.paymentId ||
    input.payment.paymentId !== input.paymentId ||
    input.payment.subjectType !== 'course_enrollment' ||
    input.payment.subjectId !== input.enrollmentId
  ) {
    throw new CanonicalCommandError('validation', {
      correlationId: input.envelope.context.correlationId,
      details: { field: 'enrollmentIds', reason: 'conflict' },
    });
  }
  if (
    isTerminalCourseEnrollmentLifecycle(input.enrollment) ||
    input.enrollment.lifecycle.status === 'pending_cancellation'
  ) {
    throw new CanonicalCommandError('validation', {
      correlationId: input.envelope.context.correlationId,
      details: { field: 'enrollmentIds', reason: 'conflict' },
    });
  }
  if (input.enrollment.lifecycle.status !== 'confirmed') {
    throw new CanonicalCommandError('validation', {
      correlationId: input.envelope.context.correlationId,
      details: { field: 'enrollmentIds', reason: 'conflict' },
    });
  }
  if (input.mode === 'account_self_service' && !isPaymentFullyFundedForService(input.payment)) {
    throw new CanonicalCommandError('validation', {
      correlationId: input.envelope.context.correlationId,
      details: { field: 'paymentId', reason: 'conflict' },
    });
  }
}

function metadataFromEnvelope(
  envelope: CommandEnvelope,
  environment: CommandExecutionEnvironment
): CommandMetadata {
  const identity = resolveCommandIdempotencyIdentity(envelope, environment.scope);
  return {
    commandId: identity.commandKey,
    correlationId: envelope.context.correlationId,
  };
}

function revisionAuditLink(envelope: CommandEnvelope, metadata: CommandMetadata) {
  return {
    createdByCommandId: metadata.commandId,
    lastChangedByCommandId: metadata.commandId,
    correlationId: metadata.correlationId,
  };
}

function monetaryActorFromEnvelope(envelope: CommandEnvelope<'create_course_enrollments'>) {
  const actor = envelope.context.actor;
  if (actor.kind === 'account') {
    return { kind: 'account' as const, accountId: actor.accountId };
  }
  if (actor.kind === 'guest') {
    return { kind: 'guest' as const, guestSubjectId: actor.guestSubjectId };
  }
  if (actor.kind === 'system') {
    return { kind: 'system' as const, systemActorId: actor.systemActorId };
  }
  return { kind: 'provider' as const, providerId: actor.providerId };
}

function unpaidPaymentProjection(price: KztMinorUnits): PaymentAccountingProjection {
  return {
    ...initialUnpaidPaymentFields(price),
    paymentStatus: 'unpaid',
  };
}

function initialUnpaidPaymentFields(price: KztMinorUnits): PaymentAccountingFields {
  return {
    originalPrice: price,
    price,
    paidAmount: KztMinorUnitsSchema.parse(0),
    refundedAmount: KztMinorUnitsSchema.parse(0),
    retainedAmount: KztMinorUnitsSchema.parse(0),
    settledAmount: KztMinorUnitsSchema.parse(0),
    writtenOffAmount: KztMinorUnitsSchema.parse(0),
    outstandingAmount: price,
  };
}

async function loadParticipantBlocksForCourseDays(
  session: Parameters<typeof readAndPlanAcquireResourceClaim>[0],
  input: {
    readonly participantId: CourseEnrollment['participantId'];
    readonly courseDays: readonly CourseDay[];
  }
) {
  const participantBlocks = [];
  const instructorIds = new Set<string>();
  for (const courseDay of input.courseDays) {
    for (const instructorId of courseDay.actualInstructorIds) {
      instructorIds.add(instructorId as string);
    }
  }
  for (const instructorId of instructorIds) {
    for (const createdByKind of ['participant_manager', 'instructor'] as const) {
      const blockPath = participantBlockPath(
        participantBlockIdFromDirection({
          participantId: input.participantId,
          instructorId: instructorId as CourseDay['actualInstructorIds'][number],
          createdByKind,
        })
      );
      const blockRead = await session.tx.get({ path: blockPath });
      session.plan.planRead({ path: blockPath, category: 'authorization_check' });
      const block = parseParticipantBlock(blockRead.exists ? blockRead.data : undefined);
      if (block) {
        participantBlocks.push(block);
      }
    }
  }
  return participantBlocks;
}

function assertNoBlocksForCourseDays(
  envelope: CommandEnvelope<'create_course_enrollments'>,
  input: {
    readonly participant: import('@ski-academy/shared-domain').Participant;
    readonly courseDays: readonly CourseDay[];
    readonly participantBlocks: readonly import('@ski-academy/shared-domain').ParticipantBlock[];
  }
): void {
  const topology = buildParticipantAccessTopology({
    participant: input.participant,
    additionalBlocks: input.participantBlocks,
  });
  const instructorIds = new Set<string>();
  for (const courseDay of input.courseDays) {
    for (const instructorId of courseDay.actualInstructorIds) {
      instructorIds.add(instructorId as string);
    }
  }
  for (const instructorId of instructorIds) {
    if (
      evaluateNewServiceBlocked(
        topology,
        input.participant.participantId,
        instructorId as CourseDay['actualInstructorIds'][number]
      )
    ) {
      throw new CanonicalCommandError('blocked_relationship', {
        correlationId: envelope.context.correlationId,
        details: { resourceKind: 'participant', reason: 'conflict' },
      });
    }
  }
}

async function createCourseEnrollmentsHandler(
  envelope: CommandEnvelope<'create_course_enrollments'>,
  environment: GuestCourseEnrollmentCommandEnvironment & {
    readonly guestReservationAdmission?: GuestReservationAdmissionPolicy;
  },
  executor: Parameters<typeof executeAuthoritativeIdempotentCanonicalCommand>[0]['executor']
): Promise<CommandResult<'create_course_enrollments'>> {
  const metadata = metadataFromEnvelope(envelope, environment);
  try {
    assertUniqueEnrollmentParticipantIds(envelope.intent.participantIds);
  } catch {
    throw new CanonicalCommandError('validation', {
      correlationId: envelope.context.correlationId,
      details: { field: 'participantIds', reason: 'conflict' },
    });
  }

  const mode = resolveCourseEnrollmentCreationAuthorization(envelope);
  if (mode !== 'guest' && envelope.intent.guestComment !== undefined) {
    throw new CanonicalCommandError('validation', {
      correlationId: envelope.context.correlationId,
      details: { field: 'guestComment', reason: 'unsupported' },
    });
  }
  const guestContactDetails =
    mode === 'guest' ? guestContactDetailsFromCommand(envelope) : undefined;
  if (mode === 'guest') {
    assertGuestCourseEnrollmentRequestContext(envelope);
    for (const enrollmentId of envelope.intent.enrollmentIds!) {
      assertGuestActorMatchesEnrollment(envelope, enrollmentId);
    }
  }
  const enrollmentIds = resolveCreateCourseEnrollmentIds({
    commandId: metadata.commandId,
    participantIds: envelope.intent.participantIds,
    enrollmentIds: envelope.intent.enrollmentIds,
    requireProvidedIds: mode === 'guest',
  });
  const courseDocumentPath = coursePath(envelope.intent.courseId);

  let courseRecord!: Course;
  let courseDays!: readonly CourseDay[];
  let plannedCourseRevision = AggregateRevisionSchema.parse(1);
  let plannedEnrollments: PlannedParticipantEnrollment[] = [];
  let payerAccountId: import('@ski-academy/shared-domain').AccountId | undefined;
  let walletRecord: Wallet | undefined;
  let walletExists = false;
  let walletDocumentPath = '';
  let plannedWalletRevision = AggregateRevisionSchema.parse(1);
  let plannedWalletEventRevision = AggregateRevisionSchema.parse(0);
  let walletFunding = KztMinorUnitsSchema.parse(0);
  let servicePrice!: KztMinorUnits;
  let totalServicePrice!: KztMinorUnits;
  let includeWalletEffect = false;
  let stageMonetaryEvents = false;
  let stagedEventIds: ReturnType<typeof monetaryEventIdFromCourseEnrollmentInitialCharge>[] = [];
  let underfunded = false;
  let equivalentReplayOnly = false;
  let admissionPlan: GuestReservationAdmissionPlan | undefined;
  const guestLinkCredentials: GuestCourseEnrollmentLinkCredential[] = [];

  const handler: AuthoritativeIdempotentCanonicalCommandHandler<'create_course_enrollments'> = {
    authorizeReplay: async (session, result) => {
      if (mode !== 'guest' || result.status !== 'success') return;
      const payload = parseCommandResultPayload(envelope.kind, result.payload);
      const credentials = payload.success ? payload.data.guestLinkCredentials ?? [] : undefined;
      const secret = environment.guestActionTokenSecret;
      const enrollmentId = enrollmentIds[0]!;
      const guestSubjectId = guestSubjectIdFromCourseEnrollmentId(enrollmentId);
      const now = timestampFromDate(environment.clock.now());
      if (
        secret &&
        isGuestReservationPrivateCreateKey(envelope.context.idempotencyKey) &&
        credentials?.length === 1 && credentials.every((credential) =>
          credential.enrollmentId === enrollmentId &&
          credential.guestSubjectId === guestSubjectId &&
          verifyGuestCourseEnrollmentActionCredentialPartsAuthoritative({
            secret,
            ...credential,
            now,
            expectedEnrollmentId: enrollmentId,
            expectedGuestSubjectId: guestSubjectId,
            expectedPurpose: 'link_guest_course_enrollment',
          }).valid
        )
      ) {
        const path = courseEnrollmentPath(enrollmentId);
        const read = await session.tx.get({ path });
        session.plan.planRead({ path, category: 'authorization_check' });
        const enrollment = parseCourseEnrollment(read.exists ? read.data : undefined);
        if (enrollment &&
            enrollment.enrollmentId === enrollmentId &&
            enrollment.courseId === envelope.intent.courseId &&
            enrollment.participantId === envelope.intent.participantIds[0] &&
            enrollment.payerAccountId === undefined &&
            enrollment.guestAccountLink === undefined &&
            enrollment.attribution.bookingOrigin === 'guest' &&
            enrollment.attribution.bookedBy.kind === 'guest' &&
            enrollment.attribution.bookedBy.guestSubjectId === guestSubjectId
        ) {
          const participantId = enrollment.participantId;
          const path = participantPath(participantId);
          session.plan.planRead({ path, category: 'authorization_check' });
          const participantRead = await session.tx.get({ path });
          const participant = parseParticipant(participantRead.data);
          if (!participant || participant.lifecycle.status !== 'active' ||
              participant.management.kind !== 'unmanaged_guest' ||
              participant.initialManagementEligibleAccountId !== undefined ||
              participant.participantId !== participantId) {
            rejectGuestParticipantProof(envelope);
          }
          if (!courseEnrollmentCreatedGuestParticipant(enrollment, participant)) {
            await assertGuestParticipantReuseProof(
              session, envelope, participant, participantId, envelope.intent.guestParticipantProof, secret, now
            );
          }
          return;
        }
      }
      throw new CanonicalCommandError('unauthorized', {
        correlationId: envelope.context.correlationId,
      });
    },
    read: async (session) => {
      admissionPlan = undefined;
      guestLinkCredentials.length = 0;
      const authorizationAccountReadCache = new Map<
        string,
        { readonly exists: boolean; readonly data?: Record<string, unknown> }
      >();
      const readAuthorizationAccount = async (path: string) => {
        const cached = authorizationAccountReadCache.get(path);
        if (cached) return cached;
        session.plan.planRead({ path, category: 'authorization_check' });
        const snapshot = await session.tx.get({ path });
        authorizationAccountReadCache.set(path, snapshot);
        return snapshot;
      };
      const now = timestampFromDate(environment.clock.now());
      const courseRead = await session.tx.get({ path: courseDocumentPath });
      session.plan.planRead({ path: courseDocumentPath, category: 'aggregate' });
      const parsedCourse = parseCourse(courseRead.exists ? courseRead.data : undefined);
      if (!parsedCourse) {
        throw new CanonicalCommandError('validation', {
          correlationId: envelope.context.correlationId,
          details: { field: 'courseId', reason: 'conflict' },
        });
      }
      courseRecord = parsedCourse;
      if (envelope.context.expectedRevision !== undefined) {
        assertExpectedRevision({
          correlationId: envelope.context.correlationId,
          expectedRevision: envelope.context.expectedRevision,
          currentRevision: courseRecord.revision,
        });
      }

      const dayDocuments = await session.tx.query({
        collection: courseDaysCollectionPath(envelope.intent.courseId),
        where: { field: 'courseId', op: '==', value: envelope.intent.courseId },
      });
      session.plan.planRead({
        path: `${courseDaysCollectionPath(envelope.intent.courseId)}/query`,
        category: 'aggregate',
      });
      courseDays = sortedCourseDays(
        parseCourseDays(dayDocuments.map((document) => ({ data: document.data ?? {} })))
      );
      if (!isCourseOperationalForEnrollment(courseRecord, courseDays)) {
        throw new CanonicalCommandError('validation', {
          correlationId: envelope.context.correlationId,
          details: { field: 'courseId', reason: 'unsupported' },
        });
      }

      const contentPath = courseCatalogContentPath(courseRecord.courseId);
      session.plan.planRead({ path: contentPath, category: 'aggregate' });
      const contentRead = await session.tx.get({ path: contentPath });
      const content = parseCourseCatalogContent(contentRead.data);
      if (contentRead.data?.isHidden === true) {
        throw new CanonicalCommandError('validation', {
          correlationId: envelope.context.correlationId,
          details: { field: 'courseId', reason: 'unsupported' },
        });
      }

      const seatCount = envelope.intent.participantIds.length;
      if (seatCount * courseDays.length > 64 * 4) {
        throw new CanonicalCommandError('operation_too_large', {
          correlationId: envelope.context.correlationId,
        });
      }

      if (
        !isCourseEnrollmentAllowedBeforeStart({
          now,
          courseStartsAt: courseRecord.startAt,
        })
      ) {
        throw new CanonicalCommandError('validation', {
          correlationId: envelope.context.correlationId,
          details: { field: 'courseId', reason: 'out_of_range' },
        });
      }

      // Capacity is enforced after filtering already-applied enrollments below.
      servicePrice = courseRecord.price;
      const claimMetadata = {
        correlationId: metadata.correlationId,
        commandId: metadata.commandId,
        decidedAt: environment.clock.decidedAt(),
      };
      const decidedAtTimestamp = timestampFromDate(environment.clock.decidedAt());
      const seatInterval = courseSeatClaimInterval({
        decidedAt: decidedAtTimestamp,
        course: courseRecord,
      });

      const nextPlanned: PlannedParticipantEnrollment[] = [];
      const resourceClaimGuardOverlay: InTransactionGuardOverlay = new Map();
      const resourceClaimGuardReadCache = new Map<
        string,
        { readonly exists: boolean; readonly data?: Record<string, unknown> }
      >();

      const readManagedAuthorization = async (
        existingParticipant: ReturnType<typeof parseParticipant>
      ) => {
        const participantRecord = assertManagedParticipantRecord(envelope, existingParticipant);
        assertTestMutableSubjectScope({
          correlationId: envelope.context.correlationId,
          scope: session.scope,
          persisted: participantRecord,
        });
        if (participantRecord.management.kind !== 'managed') {
          throw new CanonicalCommandError('forbidden', {
            correlationId: envelope.context.correlationId,
            details: { resourceKind: 'participant', reason: 'conflict' },
          });
        }
        const managementRead = await session.tx.get({
          path: participantManagementPath(participantRecord.management.participantManagementId),
        });
        session.plan.planRead({
          path: participantManagementPath(participantRecord.management.participantManagementId),
          category: 'authorization_check',
        });
        const managementRecord = parseParticipantManagement(
          managementRead.exists ? managementRead.data : undefined
        );
        if (!managementRecord || managementRecord.status !== 'active') {
          throw new CanonicalCommandError('forbidden', {
            correlationId: envelope.context.correlationId,
            details: { resourceKind: 'participant', reason: 'conflict' },
          });
        }

        const actor = requireAccountActor(envelope);
        const actorAccountRead = await readAuthorizationAccount(accountPath(actor.accountId));
        const actorAccount = parseAccount(
          actorAccountRead.exists ? actorAccountRead.data : undefined
        );
        if (!actorAccount || actorAccount.lifecycle.status !== 'active') {
          throw new CanonicalCommandError('forbidden', {
            correlationId: envelope.context.correlationId,
          });
        }

        const authorization = resolveManagedEnrollmentAuthorization(envelope, mode, {
          account: actorAccount,
          participant: participantRecord,
          management: managementRecord,
        });

        const payerRead = await readAuthorizationAccount(
          accountPath(authorization.payerAccountId!)
        );
        const payerAccount = parseAccount(payerRead.exists ? payerRead.data : undefined);
        if (!payerAccount || payerAccount.lifecycle.status !== 'active') {
          throw new CanonicalCommandError('validation', {
            correlationId: envelope.context.correlationId,
            details: { resourceKind: 'participant', reason: 'conflict' },
          });
        }
        await assertPayerAccountAuthority({
          session,
          correlationId: envelope.context.correlationId,
          accountId: authorization.payerAccountId!,
          account: payerAccount,
        });

        return { participantRecord, authorization };
      };

      for (const [index, participantId] of envelope.intent.participantIds.entries()) {
        const enrollmentId = enrollmentIds[index]!;
        const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
        const enrollmentDocumentPath = courseEnrollmentPath(enrollmentId);
        const paymentPathValue = paymentPath(paymentId);

        const enrollmentRead = await session.tx.get({ path: enrollmentDocumentPath });
        session.plan.planRead({ path: enrollmentDocumentPath, category: 'aggregate' });
        const paymentRead = await session.tx.get({ path: paymentPathValue });
        session.plan.planRead({ path: paymentPathValue, category: 'payment_wallet' });

        const existingEnrollment = parseCourseEnrollment(
          enrollmentRead.exists ? enrollmentRead.data : undefined
        );
        const existingPayment = parsePayment(paymentRead.exists ? paymentRead.data : undefined);

        if (existingEnrollment || existingPayment) {
          if (!existingEnrollment || !existingPayment) {
            throw new CanonicalCommandError('validation', {
              correlationId: envelope.context.correlationId,
              details: { field: 'enrollmentIds', reason: 'conflict' },
            });
          }
          if (mode === 'guest') {
            throw new CanonicalCommandError('unauthorized', {
              correlationId: envelope.context.correlationId,
            });
          }
          assertEquivalentExistingCourseEnrollment({
            envelope,
            enrollment: existingEnrollment,
            payment: existingPayment,
            courseId: envelope.intent.courseId,
            participantId,
            enrollmentId,
            paymentId,
            mode,
          });
          // A different command key may replay existing seats alongside new ones.
          // Verify their current management too before deriving the party capability.
          let replayAuthorization: CourseEnrollmentCreationAuthorization = { mode };
          if (mode === 'account_self_service') {
            const path = participantPath(participantId);
            session.plan.planRead({ path, category: 'authorization_check' });
            const read = await session.tx.get({ path });
            replayAuthorization = (
              await readManagedAuthorization(parseParticipant(read.exists ? read.data : undefined))
            ).authorization;
          }
          nextPlanned.push({
            participantId,
            enrollmentId,
            paymentId,
            authorization: replayAuthorization,
            paymentProjection: {
              originalPrice: existingPayment.originalPrice,
              price: existingPayment.price,
              paidAmount: existingPayment.paidAmount,
              refundedAmount: existingPayment.refundedAmount,
              retainedAmount: existingPayment.retainedAmount,
              settledAmount: existingPayment.settledAmount,
              writtenOffAmount: existingPayment.writtenOffAmount,
              outstandingAmount: existingPayment.outstandingAmount,
              paymentStatus: existingPayment.paymentStatus,
            },
            dayClaimPlans: [],
            alreadyApplied: true,
          });
          continue;
        }

        const participantRead = await session.tx.get({ path: participantPath(participantId) });
        session.plan.planRead({ path: participantPath(participantId), category: 'aggregate' });
        const existingParticipant = parseParticipant(
          participantRead.exists ? participantRead.data : undefined
        );

        let authorization: CourseEnrollmentCreationAuthorization = { mode };
        let shouldCreateGuestParticipant = false;
        let guestParticipantProfile:
          | import('@ski-academy/shared-domain').GuestCourseParticipantProfileFromTransport
          | undefined;
        let participantRecord!: import('@ski-academy/shared-domain').Participant;
        let guestParticipantToUpdate: import('@ski-academy/shared-domain').Participant | undefined;

        if (mode === 'guest') {
          guestParticipantProfile = resolveGuestParticipantProfileForCourseEnrollment(envelope);
          if (
            content?.courseId !== courseRecord.courseId ||
            !content.discipline ||
            guestParticipantProfile.discipline !== content.discipline
          ) {
            throw new CanonicalCommandError('validation', {
              correlationId: envelope.context.correlationId,
              details: { field: 'discipline', reason: 'conflict' },
            });
          }
          if (!participantRead.exists) {
            if (envelope.intent.guestParticipantProof) rejectGuestParticipantProof(envelope);
            shouldCreateGuestParticipant = true;
            session.plan.planMutation({
              path: participantPath(participantId),
              kind: 'create',
              category: 'aggregate',
              estimatedPayloadBytes: PARTICIPANT_ACCESS_PLANNING_ESTIMATES.participantBytes,
            });
            participantRecord = {
              participantId,
              displayName: guestParticipantProfile.displayName,
              age:
                guestParticipantProfile.ageYears === undefined
                  ? { kind: 'unknown' }
                  : { kind: 'age_years', years: guestParticipantProfile.ageYears },
              ...(guestParticipantProfile.skillLevel === undefined
                ? {}
                : { skillLevel: guestParticipantProfile.skillLevel }),
              discipline: guestParticipantProfile.discipline,
              management: { kind: 'unmanaged_guest' },
              lifecycle: { status: 'active' },
              revision: AggregateRevisionSchema.parse(1),
              createdAt: timestampFromDate(environment.clock.now()),
              updatedAt: timestampFromDate(environment.clock.now()),
              audit: revisionAuditLink(envelope, metadata),
            };
          } else {
            participantRecord = await assertGuestParticipantReuseProof(
              session, envelope, existingParticipant, participantId, envelope.intent.guestParticipantProof,
              environment.guestActionTokenSecret, now
            );
            if (
              participantRecord.displayName !== guestParticipantProfile.displayName ||
              (guestParticipantProfile.ageYears !== undefined &&
                (participantRecord.age.kind !== 'age_years' ||
                  participantRecord.age.years !== guestParticipantProfile.ageYears)) ||
              participantRecord.discipline !== guestParticipantProfile.discipline ||
              (guestParticipantProfile.skillLevel !== undefined &&
                participantRecord.skillLevel !== guestParticipantProfile.skillLevel)
            ) {
              const relationships = await session.tx.query({
                collection: CANONICAL_COLLECTIONS.instructorRelationships,
                where: { field: 'participantId', op: '==', value: participantId },
                limit: 1,
              });
              session.plan.planRead({
                path: `${CANONICAL_COLLECTIONS.instructorRelationships}/query`,
                category: 'authorization_check',
              });
              if (relationships.length > 0) {
                throw new CanonicalCommandError('forbidden', {
                  correlationId: envelope.context.correlationId,
                  details: { resourceKind: 'participant', reason: 'conflict' },
                });
              }
              guestParticipantToUpdate = participantRecord;
              session.plan.planMutation({
                path: participantPath(participantId),
                kind: 'update',
                category: 'aggregate',
                estimatedPayloadBytes: PARTICIPANT_ACCESS_PLANNING_ESTIMATES.participantBytes,
              });
            }
          }
          authorization = { mode: 'guest' };
          const guestBlocks = await loadParticipantBlocksForCourseDays(session, {
            participantId,
            courseDays,
          });
          assertNoBlocksForCourseDays(envelope, {
            participant: participantRecord,
            courseDays,
            participantBlocks: guestBlocks,
          });
        } else {
          const managed = await readManagedAuthorization(existingParticipant);
          participantRecord = managed.participantRecord;
          authorization = managed.authorization;

          const participantBlocks = await loadParticipantBlocksForCourseDays(session, {
            participantId,
            courseDays,
          });
          assertNoBlocksForCourseDays(envelope, {
            participant: participantRecord,
            courseDays,
            participantBlocks,
          });
        }

        const guardPlan = await readAndPlanAcquireActiveCourseEnrollmentGuard(session, {
          ...claimMetadata,
          participantId,
          courseId: envelope.intent.courseId,
          courseEnrollmentId: enrollmentId,
          accountId: authorization.payerAccountId,
        });

        const seatIdentity = buildCourseSeatClaimIdentity({
          courseId: envelope.intent.courseId,
          enrollmentId,
          occurrenceId: courseEnrollmentSeatOccurrenceId(enrollmentId),
          scope: session.scope,
        });
        const seatClaimPlan = await readAndPlanAcquireResourceClaim(session, {
          ...claimMetadata,
          identity: seatIdentity.identity,
          interval: seatInterval,
          inTransactionGuardOverlay: resourceClaimGuardOverlay,
          guardBucketReadCache: resourceClaimGuardReadCache,
          deferPlanMutations: true,
        });
        registerResourceClaimPlanInGuardOverlay(resourceClaimGuardOverlay, seatClaimPlan);

        const dayClaimPlans: ResourceClaimOperationPlan[] = [];
        for (const courseDay of courseDays) {
          const dayIdentity = buildParticipantCourseDayEnrollmentClaimIdentity({
            participantId,
            enrollmentId,
            courseDay,
            scope: session.scope,
          });
          const dayClaimPlan = await readAndPlanAcquireResourceClaim(session, {
            ...claimMetadata,
            identity: dayIdentity.identity,
            interval: courseDay.interval,
            inTransactionGuardOverlay: resourceClaimGuardOverlay,
            guardBucketReadCache: resourceClaimGuardReadCache,
            deferPlanMutations: true,
          });
          registerResourceClaimPlanInGuardOverlay(resourceClaimGuardOverlay, dayClaimPlan);
          dayClaimPlans.push(dayClaimPlan);
        }

        nextPlanned.push({
          participantId,
          enrollmentId,
          paymentId,
          authorization,
          paymentProjection: unpaidPaymentProjection(servicePrice),
          guardPlan,
          seatClaimPlan,
          dayClaimPlans,
          alreadyApplied: false,
          ...((shouldCreateGuestParticipant || guestParticipantToUpdate) && guestParticipantProfile
            ? { shouldCreateGuestParticipant, guestParticipantProfile, guestParticipantToUpdate }
            : {}),
        });

        session.plan.planMutation({
          path: enrollmentDocumentPath,
          kind: 'create',
          category: 'aggregate',
          estimatedPayloadBytes: COURSE_ENROLLMENT_PLANNING_ESTIMATES.enrollmentBytes,
        });
        if (mode === 'guest' && guestContactDetails) {
          session.plan.planMutation({
            path: guestContactPath({ kind: 'course_enrollment', enrollmentId }),
            kind: 'create',
            category: 'aggregate',
            estimatedPayloadBytes: 512,
          });
        }
        session.plan.planMutation({
          path: paymentPathValue,
          kind: 'create',
          category: 'payment_wallet',
          estimatedPayloadBytes: FINANCE_PLANNING_ESTIMATES.paymentBytes,
        });
      }

      if (mode === 'account_self_service') {
        assertEnrollmentPartyCapability(
          envelope,
          nextPlanned.map((planned) => planned.authorization)
        );
      }
      const newPlanned = nextPlanned.filter((planned) => !planned.alreadyApplied);
      if (newPlanned.length > 0) {
        await assertResortOperatingHours(
          session,
          envelope,
          courseDays.map((day) => day.interval)
        );
      }
      planResourceClaimBatch(
        session,
        newPlanned.flatMap((planned) => [planned.seatClaimPlan!, ...planned.dayClaimPlans])
      );
      equivalentReplayOnly = newPlanned.length === 0;
      if (mode === 'guest' && !equivalentReplayOnly && environment.guestReservationAdmission) {
        admissionPlan = await readAndPlanGuestReservationAdmission(session, {
          kind: 'course',
          policy: environment.guestReservationAdmission,
          reservationPath: courseEnrollmentPath(newPlanned[0]!.enrollmentId),
          reservationExpiresAt: resolveGuestCourseReservationExpiresAt({
            createdAt: timestampFromDate(environment.clock.decidedAt()),
            courseStartsAt: courseRecord.startAt,
          }),
          now: environment.clock.now(),
          correlationId: envelope.context.correlationId,
        });
      }
      const newSeatCount = newPlanned.length;
      if (courseRecord.capacity.availableSeats < newSeatCount) {
        throw new CanonicalCommandError('unavailable', {
          correlationId: envelope.context.correlationId,
          details: { resourceKind: 'course', reason: 'conflict' },
        });
      }
      totalServicePrice = KztMinorUnitsSchema.parse(servicePrice * newSeatCount);

      const payerAccountIds = new Set(
        newPlanned
          .map((planned) => planned.authorization.payerAccountId)
          .filter((value): value is NonNullable<typeof value> => value !== undefined)
      );
      if (mode !== 'guest' && !equivalentReplayOnly && payerAccountIds.size !== 1) {
        throw new CanonicalCommandError('validation', {
          correlationId: envelope.context.correlationId,
          details: { field: 'participantIds', reason: 'unsupported' },
        });
      }
      payerAccountId =
        [...payerAccountIds][0] ??
        nextPlanned.find((planned) => planned.authorization.payerAccountId)?.authorization
          .payerAccountId;

      const guestPaymentProjection = unpaidPaymentProjection(servicePrice);

      if (equivalentReplayOnly) {
        plannedEnrollments = nextPlanned;
        includeWalletEffect = false;
        stageMonetaryEvents = false;
        stagedEventIds =
          mode === 'guest'
            ? []
            : nextPlanned
                .filter((planned) => planned.paymentProjection.paidAmount > 0)
                .map((planned) =>
                  monetaryEventIdFromCourseEnrollmentInitialCharge(planned.enrollmentId)
                );
        plannedCourseRevision = courseRecord.revision;
      } else if (mode === 'guest') {
        plannedEnrollments = nextPlanned.map((planned) =>
          planned.alreadyApplied
            ? planned
            : {
                ...planned,
                paymentProjection: guestPaymentProjection,
              }
        );
        includeWalletEffect = false;
        stageMonetaryEvents = false;
        stagedEventIds = [];
        plannedCourseRevision = nextAggregateRevision(courseRecord.revision);
        session.plan.planMutation({
          path: courseDocumentPath,
          kind: 'update',
          category: 'capacity_projection',
          estimatedPayloadBytes: COURSE_PLANNING_ESTIMATES.courseBytes,
        });
      } else if (mode === 'account_self_service') {
        walletDocumentPath = walletPath(payerAccountId!);
        const walletRead = await session.tx.get({ path: walletDocumentPath });
        session.plan.planRead({ path: walletDocumentPath, category: 'payment_wallet' });
        walletRecord = parseWallet(walletRead.exists ? walletRead.data : undefined);
        walletExists = walletRead.exists;
        const walletBalance = walletRecord?.balance ?? 0;
        if (walletBalance < totalServicePrice) {
          throw new CanonicalCommandError('insufficient_funds', {
            correlationId: envelope.context.correlationId,
          });
        }
        walletFunding = totalServicePrice;
        const fundedProjection = applyExternalPaymentFunding(
          initialUnpaidPaymentFields(servicePrice),
          servicePrice
        );
        if (!isPaymentFullyFundedForService(fundedProjection)) {
          throw new CanonicalCommandError('insufficient_funds', {
            correlationId: envelope.context.correlationId,
          });
        }
        plannedEnrollments = nextPlanned.map((planned) =>
          planned.alreadyApplied
            ? planned
            : {
                ...planned,
                paymentProjection: fundedProjection,
              }
        );
        includeWalletEffect = true;
        stageMonetaryEvents = true;
        stagedEventIds = newPlanned.map((planned) =>
          monetaryEventIdFromCourseEnrollmentInitialCharge(planned.enrollmentId)
        );
        plannedWalletEventRevision = walletExists
          ? nextAggregateRevision(walletRecord!.eventRevision)
          : AggregateRevisionSchema.parse(1);
        plannedWalletRevision = walletExists
          ? nextAggregateRevision(walletRecord!.revision)
          : AggregateRevisionSchema.parse(1);
        plannedCourseRevision = nextAggregateRevision(courseRecord.revision);
        session.plan.planMutation({
          path: courseDocumentPath,
          kind: 'update',
          category: 'capacity_projection',
          estimatedPayloadBytes: COURSE_PLANNING_ESTIMATES.courseBytes,
        });
        session.plan.planMutation({
          path: walletDocumentPath,
          kind: walletExists ? 'update' : 'create',
          category: 'payment_wallet',
          estimatedPayloadBytes: FINANCE_PLANNING_ESTIMATES.walletBytes,
        });
        for (const eventId of stagedEventIds) {
          session.plan.planMutation({
            path: monetaryEventPath(eventId),
            kind: 'create',
            category: 'payment_wallet',
            estimatedPayloadBytes: FINANCE_PLANNING_ESTIMATES.monetaryEventBytes,
          });
        }
      } else {
        walletDocumentPath = walletPath(payerAccountId!);
        const walletRead = await session.tx.get({ path: walletDocumentPath });
        session.plan.planRead({ path: walletDocumentPath, category: 'payment_wallet' });
        walletRecord = parseWallet(walletRead.exists ? walletRead.data : undefined);
        walletExists = walletRead.exists;
        let remainingWallet = walletRecord?.balance ?? 0;
        const paymentProjections: PaymentAccountingProjection[] = [];
        for (let index = 0; index < newSeatCount; index += 1) {
          const seatFunding = KztMinorUnitsSchema.parse(Math.min(remainingWallet, servicePrice));
          paymentProjections.push(
            applyExternalPaymentFunding(initialUnpaidPaymentFields(servicePrice), seatFunding)
          );
          remainingWallet -= seatFunding;
        }
        walletFunding = KztMinorUnitsSchema.parse((walletRecord?.balance ?? 0) - remainingWallet);
        underfunded = paymentProjections.some((projection) => projection.outstandingAmount > 0);
        assertAdminEnrollmentUnderpaymentReason(
          envelope,
          Math.max(0, ...paymentProjections.map((projection) => projection.outstandingAmount))
        );
        let newIndex = 0;
        plannedEnrollments = nextPlanned.map((planned) => {
          if (planned.alreadyApplied) {
            return planned;
          }
          const paymentProjection = paymentProjections[newIndex]!;
          newIndex += 1;
          return {
            ...planned,
            paymentProjection,
          };
        });
        includeWalletEffect = walletFunding > 0;
        stageMonetaryEvents = walletFunding > 0;
        stagedEventIds = plannedEnrollments
          .filter((planned) => !planned.alreadyApplied && planned.paymentProjection.paidAmount > 0)
          .map((planned) => monetaryEventIdFromCourseEnrollmentInitialCharge(planned.enrollmentId));
        plannedWalletEventRevision = walletExists
          ? nextAggregateRevision(walletRecord!.eventRevision)
          : AggregateRevisionSchema.parse(1);
        plannedWalletRevision = walletExists
          ? nextAggregateRevision(walletRecord!.revision)
          : AggregateRevisionSchema.parse(1);
        plannedCourseRevision = nextAggregateRevision(courseRecord.revision);
        session.plan.planMutation({
          path: courseDocumentPath,
          kind: 'update',
          category: 'capacity_projection',
          estimatedPayloadBytes: COURSE_PLANNING_ESTIMATES.courseBytes,
        });
        if (includeWalletEffect) {
          session.plan.planMutation({
            path: walletDocumentPath,
            kind: walletExists ? 'update' : 'create',
            category: 'payment_wallet',
            estimatedPayloadBytes: FINANCE_PLANNING_ESTIMATES.walletBytes,
          });
        }
        for (const eventId of stagedEventIds) {
          session.plan.planMutation({
            path: monetaryEventPath(eventId),
            kind: 'create',
            category: 'payment_wallet',
            estimatedPayloadBytes: FINANCE_PLANNING_ESTIMATES.monetaryEventBytes,
          });
        }
      }
    },
    planAuditOutbox: async () =>
      buildCreateCourseEnrollmentsAuditPlan({
        envelope,
        courseId: envelope.intent.courseId,
        courseRevision: plannedCourseRevision,
        enrollmentIds,
        paymentIds: enrollmentIds.map((enrollmentId) =>
          paymentIdFromCourseEnrollmentId(enrollmentId)
        ),
        monetaryEventIds: stagedEventIds,
        mode,
        underfunded,
        includeWalletEffect,
        equivalentReplay: equivalentReplayOnly,
        notificationAccountId: payerAccountId,
        walletRevision: includeWalletEffect ? plannedWalletRevision : undefined,
      }),
    execute: async (session, context) => {
      try {
        if (admissionPlan) commitGuestReservationAdmission(session, admissionPlan);
        const decidedAt = timestampFromDate(context.decidedAt);
        const audit = revisionAuditLink(envelope, metadata);
        const newEnrollments = plannedEnrollments.filter((planned) => !planned.alreadyApplied);
        if (newEnrollments.length > 0) {
          const updatedCourse: Course = {
            ...courseRecord,
            capacity: {
              ...courseRecord.capacity,
              availableSeats: courseRecord.capacity.availableSeats - newEnrollments.length,
            },
            revision: plannedCourseRevision,
            updatedAt: decidedAt,
            audit: {
              ...courseRecord.audit,
              lastChangedByCommandId: metadata.commandId,
              correlationId: metadata.correlationId,
            },
          };
          session.tx.update(
            { path: courseDocumentPath },
            courseToFirestoreWritePayload(updatedCourse as Record<string, unknown>)
          );
        }

        const claimMetadata = {
          correlationId: metadata.correlationId,
          commandId: metadata.commandId,
          decidedAt: context.decidedAt,
        };

        for (const planned of plannedEnrollments) {
          if (planned.alreadyApplied) continue;

          if (planned.shouldCreateGuestParticipant && planned.guestParticipantProfile) {
            const guestParticipant = {
              participantId: planned.participantId,
              displayName: planned.guestParticipantProfile.displayName,
              age:
                planned.guestParticipantProfile.ageYears === undefined
                  ? { kind: 'unknown' }
                  : { kind: 'age_years', years: planned.guestParticipantProfile.ageYears },
              ...(planned.guestParticipantProfile.skillLevel === undefined
                ? {}
                : { skillLevel: planned.guestParticipantProfile.skillLevel }),
              discipline: planned.guestParticipantProfile.discipline,
              management: { kind: 'unmanaged_guest' },
              lifecycle: { status: 'active' },
              revision: AggregateRevisionSchema.parse(1),
              createdAt: decidedAt,
              updatedAt: decidedAt,
              audit,
            };
            session.tx.create(
              { path: participantPath(planned.participantId) },
              guestParticipant as Record<string, unknown>
            );
          } else if (planned.guestParticipantToUpdate && planned.guestParticipantProfile) {
            const existing = planned.guestParticipantToUpdate;
            session.tx.update(
              { path: participantPath(planned.participantId) },
              {
                ...existing,
                displayName: planned.guestParticipantProfile.displayName,
                ...(planned.guestParticipantProfile.ageYears === undefined
                  ? {}
                  : {
                      age: {
                        kind: 'age_years',
                        years: planned.guestParticipantProfile.ageYears,
                      },
                    }),
                discipline: planned.guestParticipantProfile.discipline,
                ...(planned.guestParticipantProfile.skillLevel === undefined
                  ? {}
                  : { skillLevel: planned.guestParticipantProfile.skillLevel }),
                revision: nextAggregateRevision(existing.revision),
                updatedAt: decidedAt,
                audit: {
                  ...existing.audit,
                  lastChangedByCommandId: metadata.commandId,
                  correlationId: metadata.correlationId,
                },
              }
            );
          }

          if (mode === 'guest' && guestContactDetails) {
            const subject = {
              kind: 'course_enrollment' as const,
              enrollmentId: planned.enrollmentId,
            };
            const notificationLocale = notificationLocaleFromTransportMetadata(
              envelope.context.transportMetadata
            );
            session.tx.create(
              { path: guestContactPath(subject) },
              GuestContactSchema.parse({
                subject,
                ...guestContactDetails,
                ...(notificationLocale ? { notificationLocale } : {}),
                ...canonicalScopeFields(session.scope ?? LIVE_CANONICAL_EXECUTION_SCOPE),
                createdAt: decidedAt,
              }) as Record<string, unknown>
            );
          }

          const lifecycle =
            mode === 'guest'
              ? {
                  status: 'pending' as const,
                  reservationExpiresAt: resolveGuestCourseReservationExpiresAt({
                    createdAt: decidedAt,
                    courseStartsAt: courseRecord.startAt,
                  }),
                }
              : { status: 'confirmed' as const };

          const attribution =
            mode === 'guest'
              ? {
                  bookingOrigin: 'guest' as const,
                  bookedBy: guestActorRef(
                    guestSubjectIdFromCourseEnrollmentId(planned.enrollmentId)
                  ),
                }
              : {
                  bookingOrigin:
                    mode === 'administrator' ? ('admin' as const) : ('account' as const),
                  bookedBy: accountActorRef(planned.authorization.bookedByAccountId!),
                };

          const enrollment: CourseEnrollment = CourseEnrollmentSchema.parse({
            enrollmentId: planned.enrollmentId,
            participantId: planned.participantId,
            courseId: envelope.intent.courseId,
            originalCourseId: envelope.intent.courseId,
            ...(envelope.intent.guestComment === undefined
              ? {}
              : { guestComment: envelope.intent.guestComment }),
            attribution,
            lifecycle,
            paymentId: planned.paymentId,
            ...(mode === 'guest' ? {} : { payerAccountId: planned.authorization.payerAccountId }),
            revision: AggregateRevisionSchema.parse(1),
            createdAt: decidedAt,
            updatedAt: decidedAt,
            audit,
          });

          const paymentFields = planned.paymentProjection;

          const payment: Payment = PaymentSchema.parse({
            paymentId: planned.paymentId,
            subjectType: 'course_enrollment',
            subjectId: planned.enrollmentId,
            currency: 'KZT',
            originalPrice: paymentFields.originalPrice,
            price: paymentFields.price,
            paidAmount: paymentFields.paidAmount,
            refundedAmount: paymentFields.refundedAmount,
            retainedAmount: paymentFields.retainedAmount,
            settledAmount: paymentFields.settledAmount,
            writtenOffAmount: paymentFields.writtenOffAmount,
            outstandingAmount: paymentFields.outstandingAmount,
            paymentStatus: paymentFields.paymentStatus,
            ...(mode === 'guest' ? {} : { payerAccountId: planned.authorization.payerAccountId }),
            incrementalRequirements: [],
            revision: AggregateRevisionSchema.parse(1),
            eventRevision:
              paymentFields.paidAmount > 0
                ? AggregateRevisionSchema.parse(1)
                : AggregateRevisionSchema.parse(0),
            createdAt: decidedAt,
            updatedAt: decidedAt,
          });

          session.tx.create(
            { path: courseEnrollmentPath(planned.enrollmentId) },
            enrollmentToFirestoreWritePayload(enrollment as Record<string, unknown>)
          );
          session.tx.create(
            { path: paymentPath(planned.paymentId) },
            financeToFirestoreWritePayload(payment as Record<string, unknown>)
          );

          commitAcquireActiveCourseEnrollmentGuard(
            session,
            {
              ...claimMetadata,
              participantId: planned.participantId,
              courseId: envelope.intent.courseId,
              courseEnrollmentId: planned.enrollmentId,
              accountId: planned.authorization.payerAccountId,
            },
            planned.guardPlan!.guard,
            planned.guardPlan!.hadExisting
          );

          if (mode === 'guest') {
            const secret = environment.guestActionTokenSecret;
            if (!secret) {
              throw new CanonicalCommandError('unavailable', {
                correlationId: envelope.context.correlationId,
              });
            }
            guestLinkCredentials.push(
              guestCourseCredential({
                enrollmentId: planned.enrollmentId,
                secret,
                linkExpiresAt: courseRecord.scheduleProjection.finalCourseDayEndsAt,
                verifiedReusedParticipantId: planned.shouldCreateGuestParticipant ? undefined : planned.participantId,
                cancellationExpiresAt: resolveGuestCourseReservationExpiresAt({
                  createdAt: decidedAt,
                  courseStartsAt: courseRecord.startAt,
                }),
              })
            );
          }
        }

        commitResourceClaimBatch(
          session,
          newEnrollments.flatMap((planned) => [planned.seatClaimPlan!, ...planned.dayClaimPlans]),
          claimMetadata
        );

        if (includeWalletEffect && payerAccountId) {
          const wallet = walletRecord ?? initialWallet(payerAccountId, decidedAt);
          const newBalance = debitWalletBalance(wallet.balance, walletFunding);
          const updatedWallet = mergeWalletBalance(wallet, newBalance, {
            revision: plannedWalletRevision,
            eventRevision: plannedWalletEventRevision,
            updatedAt: decidedAt,
          });
          if (walletExists) {
            session.tx.update(
              { path: walletDocumentPath },
              financeToFirestoreWritePayload(updatedWallet as Record<string, unknown>)
            );
          } else {
            session.tx.create(
              { path: walletDocumentPath },
              financeToFirestoreWritePayload(updatedWallet as Record<string, unknown>)
            );
          }
        }

        if (stageMonetaryEvents && payerAccountId) {
          let walletEventRevision = plannedWalletEventRevision;
          for (const planned of plannedEnrollments) {
            if (planned.alreadyApplied || planned.paymentProjection.paidAmount <= 0) {
              continue;
            }
            const eventId = monetaryEventIdFromCourseEnrollmentInitialCharge(planned.enrollmentId);
            const beforePayment = initialUnpaidPaymentFields(servicePrice);
            const monetaryEvent: MonetaryEvent = {
              eventId,
              eventKind: 'course_charge',
              currency: 'KZT',
              paymentId: planned.paymentId,
              subjectType: 'course_enrollment',
              subjectId: planned.enrollmentId,
              walletAccountId: payerAccountId,
              walletBalanceDelta: -planned.paymentProjection.paidAmount,
              paymentEffect: paymentEffectFromProjectionChange(
                beforePayment,
                planned.paymentProjection
              ),
              sourceKind: 'wallet',
              payerAccountIdAtEvent: payerAccountId,
              actor: monetaryActorFromEnvelope(envelope),
              commandId: metadata.commandId,
              correlationId: metadata.correlationId,
              paymentEventRevision: AggregateRevisionSchema.parse(1),
              walletEventRevision,
              occurredAt: decidedAt,
              recordedAt: decidedAt,
            };
            session.tx.create(
              { path: monetaryEventPath(eventId) },
              financeToFirestoreWritePayload(monetaryEvent as Record<string, unknown>)
            );
            walletEventRevision = nextAggregateRevision(walletEventRevision);
          }
        }

        return commandSuccessResult(envelope.kind, envelope.context.correlationId, {
          outcome: equivalentReplayOnly ? 'already_exists' : 'created',
          ...(mode === 'guest' && guestLinkCredentials.length > 0 ? { guestLinkCredentials } : {}),
        });
      } catch (error) {
        mapFinanceDomainError(envelope, error);
      }
    },
  };

  let replayed = false;
  const result = await executeAuthoritativeIdempotentCanonicalCommand({
    envelope,
    environment,
    executor,
    revisionTarget: {
      ref: { path: courseDocumentPath },
      requireExpectedRevision: envelope.context.expectedRevision !== undefined,
    },
    handler,
    onSettled: (observation) => {
      replayed = observation.replayed;
    },
  });
  // Stored creation results still say "created". Expose an equivalent success
  // for self-service replay so the client does not repeat debit/success effects.
  if (mode === 'account_self_service' && replayed && result.status === 'success') {
    return { ...result, payload: { ...result.payload, outcome: 'already_exists' } };
  }
  return result;
}

export function createCourseEnrollmentCommandHandlers(
  executor: Parameters<typeof executeAuthoritativeIdempotentCanonicalCommand>[0]['executor'],
  guestActionTokenSecret?: string,
  guestReservationAdmission?: GuestReservationAdmissionPolicy
): Pick<CommandHandlerMap, 'create_course_enrollments'> {
  const environmentBase = (
    environment: CommandExecutionEnvironment
  ): GuestCourseEnrollmentCommandEnvironment & {
    readonly guestReservationAdmission?: GuestReservationAdmissionPolicy;
  } => ({
    ...environment,
    guestActionTokenSecret,
    guestReservationAdmission,
  });

  return {
    create_course_enrollments: (envelope, environment) =>
      createCourseEnrollmentsHandler(envelope, environmentBase(environment), executor),
  };
}
