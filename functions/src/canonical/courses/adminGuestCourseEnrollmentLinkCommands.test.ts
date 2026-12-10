import { describe, expect, it } from 'vitest';
import {
  AccountIdSchema,
  AccountSchema,
  AggregateRevisionSchema,
  CorrelationIdSchema,
  GUEST_ACTION_NONCE_TRANSPORT_KEY,
  GUEST_ACTION_SIGNATURE_TRANSPORT_KEY,
  CourseDayIdSchema,
  CourseEnrollmentIdSchema,
  CourseIdSchema,
  GuestSubjectIdSchema,
  InstructorIdSchema,
  MonetaryEventIdSchema,
  ParticipantIdSchema,
  accountCommandActor,
  courseEnrollmentIdFromCommandParticipant,
  guestCommandActor,
  guestParticipantTransportMetadataFromProfile,
  guestSubjectIdFromCourseEnrollmentId,
  participantManagementIdFromGuestLink,
  paymentIdFromCourseEnrollmentId,
  resolveCommandIdempotencyIdentity,
  timestampFromDate,
  type CommandEnvelope,
} from '@ski-academy/shared-domain';
import { createAuthoritativeCommandClock } from '../commands/commandClock';
import { createProductionCanonicalCommands } from '../commands/canonicalCommands';
import { createInMemoryCanonicalTransactionExecutor } from '../transactions';

const correlationId = CorrelationIdSchema.parse('correlation_admin_guest_enroll_link_01');
const adminAccountId = AccountIdSchema.parse('account_admin_guest_enroll_link_admin');
const targetAccountId = AccountIdSchema.parse('account_admin_guest_enroll_link_target');
const guestParticipantId = ParticipantIdSchema.parse('participant_admin_guest_enroll_link_guest');
const managedParticipantId = ParticipantIdSchema.parse(
  'participant_admin_guest_enroll_link_managed'
);
const dependentParticipantId = ParticipantIdSchema.parse(
  'participant_admin_guest_enroll_link_dependent'
);
const instructorId = InstructorIdSchema.parse('instructor_admin_guest_enroll_link_01');
const courseId = CourseIdSchema.parse('course_admin_guest_enroll_link_01');
const courseDayId = CourseDayIdSchema.parse('course_day_admin_guest_enroll_link_01');
const managementId = participantManagementIdFromGuestLink({
  participantId: managedParticipantId,
  accountId: targetAccountId,
});
const dependentManagementId = participantManagementIdFromGuestLink({
  participantId: dependentParticipantId,
  accountId: targetAccountId,
});
const tokenSecret = 'admin-guest-enroll-link-unit-secret';
const guestSeedSubjectId = GuestSubjectIdSchema.parse(
  'guest_subject_admin_guest_enroll_link_actor'
);
const COURSE_PRICE_KZT = 50_000;
const decidedAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const dayOneStart = timestampFromDate(new Date('2026-02-01T03:00:00.000Z'));
const dayOneEnd = timestampFromDate(new Date('2026-02-01T05:00:00.000Z'));

function environment(at = '2026-01-01T00:00:00.000Z') {
  return { clock: createAuthoritativeCommandClock(new Date(at)) };
}

function seedAccount(accountId: typeof adminAccountId) {
  return AccountSchema.parse({
    accountId,
    lifecycle: { status: 'active' },
    revision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
    audit: {
      createdByCommandId: 'command_seed_account',
      lastChangedByCommandId: 'command_seed_account',
      correlationId,
    },
  });
}

function seedManaged(
  participantId: typeof managedParticipantId,
  managementParticipantId: typeof managementId,
  authority: 'self' | 'parent_guardian'
) {
  return {
    participant: {
      participantId,
      displayName: authority === 'self' ? 'Managed Self' : 'Managed Dependent',
      age: { kind: 'age_years', years: authority === 'self' ? 18 : 12 },
      skillLevel: 'beginner',
      discipline: 'ski',
      management: { kind: 'managed', participantManagementId: managementParticipantId },
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_managed',
        lastChangedByCommandId: 'command_seed_managed',
        correlationId,
      },
    },
    management: {
      participantManagementId: managementParticipantId,
      participantId,
      accountId: targetAccountId,
      role: 'owner',
      authority,
      status: 'active',
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_management',
        lastChangedByCommandId: 'command_seed_management',
        correlationId,
      },
    },
  };
}

function baseFixture(extra: Record<string, unknown> = {}) {
  const self = seedManaged(managedParticipantId, managementId, 'self');
  const dependent = seedManaged(dependentParticipantId, dependentManagementId, 'parent_guardian');
  return {
    [`users/${adminAccountId}`]: seedAccount(adminAccountId),
    [`users/${targetAccountId}`]: seedAccount(targetAccountId),
    [`participants/${guestParticipantId}`]: {
      participantId: guestParticipantId,
      displayName: 'Guest Enrollment Source',
      age: { kind: 'age_years', years: 18 },
      skillLevel: 'beginner',
      discipline: 'ski',
      management: { kind: 'unmanaged_guest' },
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_guest',
        lastChangedByCommandId: 'command_seed_guest',
        correlationId,
      },
    },
    [`participants/${managedParticipantId}`]: self.participant,
    [`participants/${dependentParticipantId}`]: dependent.participant,
    [`participant_management/${managementId}`]: self.management,
    [`participant_management/${dependentManagementId}`]: dependent.management,
    [`instructors/${instructorId}`]: {
      id: instructorId,
      name: 'Admin Enrollment Link Coach',
      pricePerHourKZT: 12_000,
      isAvailable: true,
    },
    [`courses/${courseId}`]: {
      courseId,
      title: 'Admin Enrollment Link Course',
      price: COURSE_PRICE_KZT,
      capacity: { totalSeats: 8, availableSeats: 8 },
      instructorRosterIds: [instructorId],
      startAt: dayOneStart,
      scheduleProjection: {
        courseDayCount: 1,
        finalCourseDayEndsAt: dayOneEnd,
        courseScheduleRevision: 1,
      },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_course',
        lastChangedByCommandId: 'command_seed_course',
        correlationId,
      },
    },
    [`course_catalog_content/${courseId}`]: {
      courseId,
      discipline: 'ski',
      duration: 'One day',
      description: 'Course description',
      dates: 'January',
      bgImageUrl: '/ski.jpg',
    },
    [`courses/${courseId}/days/${courseDayId}`]: {
      courseId,
      courseDayId,
      dayOrder: 1,
      interval: { startsAt: dayOneStart, endsAt: dayOneEnd },
      timeZone: 'Asia/Almaty',
      actualInstructorIds: [instructorId],
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_day',
        lastChangedByCommandId: 'command_seed_day',
        correlationId,
      },
    },
    ...extra,
  };
}

function cloneDocs(
  snapshot: ReturnType<ReturnType<typeof createInMemoryCanonicalTransactionExecutor>['snapshot']>
): Record<string, Record<string, unknown>> {
  const docs: Record<string, Record<string, unknown>> = {};
  for (const [path, document] of snapshot.docs) {
    docs[path] = { ...(document.data as Record<string, unknown>) };
  }
  return docs;
}

function guestCreateEnvelope(idempotencyKey: string): CommandEnvelope<'create_course_enrollments'> {
  const sharedContext = {
    exercisedCapability: 'guest' as const,
    idempotencyKey,
    correlationId,
    source: 'guest_callable' as const,
    transportMetadata: guestParticipantTransportMetadataFromProfile({
      displayName: 'Guest Enrollment Source',
      ageYears: 18,
      discipline: 'ski',
      skillLevel: 'beginner',
    }),
    calendarInput: {
      localDate: '2026-02-01',
      localTime: '09:00',
      durationMinutes: 120,
    },
    timezone: 'Asia/Almaty' as const,
  };
  const draft: CommandEnvelope<'create_course_enrollments'> = {
    kind: 'create_course_enrollments',
    context: {
      ...sharedContext,
      actor: guestCommandActor(guestSeedSubjectId),
    },
    intent: {
      courseId,
      participantIds: [guestParticipantId],
    },
  };
  const identity = resolveCommandIdempotencyIdentity(draft);
  const enrollmentId = courseEnrollmentIdFromCommandParticipant({
    commandId: identity.commandKey,
    participantId: guestParticipantId,
  });
  return {
    kind: 'create_course_enrollments',
    context: {
      ...sharedContext,
      actor: guestCommandActor(guestSubjectIdFromCourseEnrollmentId(enrollmentId)),
    },
    intent: {
      courseId,
      participantIds: [guestParticipantId],
      enrollmentIds: [enrollmentId],
    },
  };
}

function adminLinkEnvelope(
  enrollmentId: ReturnType<typeof courseEnrollmentIdFromCommandParticipant>,
  overrides: Partial<
    CommandEnvelope<'link_guest_course_enrollment_to_account_as_administrator'>
  > = {}
): CommandEnvelope<'link_guest_course_enrollment_to_account_as_administrator'> {
  return {
    kind: 'link_guest_course_enrollment_to_account_as_administrator',
    context: {
      actor: accountCommandActor(adminAccountId),
      exercisedCapability: 'administrator',
      idempotencyKey: 'admin-guest-enroll-link-01',
      correlationId,
      source: 'admin_callable',
      expectedRevision: AggregateRevisionSchema.parse(1),
      ...overrides.context,
    },
    intent: {
      enrollmentId,
      targetAccountId,
      targetParticipantId: managedParticipantId,
      reasonExplanation: 'Guest is the existing managed Participant',
      ...overrides.intent,
    },
  };
}

function runCommands(
  executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
  at = '2026-01-01T00:00:00.000Z'
) {
  return createProductionCanonicalCommands(environment(at), executor, {
    guestActionTokenSecret: tokenSecret,
  });
}

async function createGuestEnrollment(extra: Record<string, unknown> = {}) {
  const fixture = baseFixture(extra);
  delete fixture[`participants/${guestParticipantId}`];
  const executor = createInMemoryCanonicalTransactionExecutor(fixture);
  const envelope = guestCreateEnvelope('admin-guest-enroll-create-01');
  const created = await runCommands(executor).execute(envelope);
  expect(created.status, JSON.stringify(created)).toBe('success');
  return {
    executor,
    enrollmentId: envelope.intent.enrollmentIds![0]!,
    credential:
      created.status === 'success' ? created.payload?.guestLinkCredentials?.[0] : undefined,
  };
}

describe('payment-driven guest course enrollment confirmation', () => {
  it('cancels a fully unpaid guest enrollment with its cancellation credential', async () => {
    const { executor, enrollmentId, credential } = await createGuestEnrollment();
    expect(credential?.cancellationCredential).toBeDefined();
    const linkTokenAttempt = await runCommands(executor).execute({
      kind: 'request_course_enrollment_cancellation',
      context: {
        actor: guestCommandActor(guestSubjectIdFromCourseEnrollmentId(enrollmentId)),
        exercisedCapability: 'guest',
        idempotencyKey: 'guest-course-link-token-cannot-cancel',
        correlationId,
        source: 'guest_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
        transportMetadata: {
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: credential!.nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: credential!.signature,
        },
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(linkTokenAttempt.status).toBe('error');
    expect(linkTokenAttempt.status === 'error' ? linkTokenAttempt.error.code : '').toBe(
      'unauthorized'
    );
    const result = await runCommands(executor).execute({
      kind: 'request_course_enrollment_cancellation',
      context: {
        actor: guestCommandActor(guestSubjectIdFromCourseEnrollmentId(enrollmentId)),
        exercisedCapability: 'guest',
        idempotencyKey: 'guest-course-voluntary-unpaid-cancel',
        correlationId,
        source: 'guest_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
        transportMetadata: {
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: credential!.cancellationCredential!.nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: credential!.cancellationCredential!.signature,
        },
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(result.status).toBe('success');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle
    ).toMatchObject({
      status: 'cancelled',
      reasonCode: 'guest_cancelled',
    });
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 0,
      refundedAmount: 0,
      writtenOffAmount: COURSE_PRICE_KZT,
      outstandingAmount: 0,
    });
    expect(
      [...executor.snapshot().docs.entries()]
        .filter(([path]) => path.startsWith('monetary_events/'))
        .map(([, document]) => document.data.eventKind)
    ).toContain('write_off');
    expect(executor.snapshot().docs.get(`courses/${courseId}`)?.data.capacity.availableSeats).toBe(
      8
    );
  });

  it('rejects guest voluntary cancellation after partial funding', async () => {
    const { executor, enrollmentId, credential } = await createGuestEnrollment();
    expect(credential?.cancellationCredential).toBeDefined();
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const paymentResult = await runCommands(executor).execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-voluntary-partial-funding',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        amount: 10_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-course-voluntary-partial-funding-ref',
      },
    });
    expect(paymentResult.status).toBe('success');
    const paymentBefore = executor.snapshot().docs.get(`payments/${paymentId}`)?.data;
    const result = await runCommands(executor).execute({
      kind: 'request_course_enrollment_cancellation',
      context: {
        actor: guestCommandActor(guestSubjectIdFromCourseEnrollmentId(enrollmentId)),
        exercisedCapability: 'guest',
        idempotencyKey: 'guest-course-voluntary-partial-cancel',
        correlationId,
        source: 'guest_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
        transportMetadata: {
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: credential!.cancellationCredential!.nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: credential!.cancellationCredential!.signature,
        },
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('pending');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toEqual(paymentBefore);
  });
  it('keeps partial funding pending and confirms atomically on the full canonical Payment', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const before = executor.snapshot();
    const claimPaths = [...before.docs.keys()].filter((path) =>
      path.startsWith('resource_claims/')
    );
    const availableSeats = before.docs.get(`courses/${courseId}`)?.data.capacity.availableSeats;

    const partial = await runCommands(executor).execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-payment-partial',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        amount: 10_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-course-payment-partial-ref',
      },
    });
    expect(partial.status).toBe('success');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('pending');

    const fullEnvelope: CommandEnvelope<'record_provider_payment_event'> = {
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-payment-full',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(2),
      },
      intent: {
        paymentId,
        amount: 40_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-course-payment-full-ref',
      },
    };
    expect((await runCommands(executor).execute(fullEnvelope)).status).toBe('success');

    const confirmed = executor.snapshot();
    expect(confirmed.docs.get(`course_enrollments/${enrollmentId}`)?.data).toMatchObject({
      lifecycle: { status: 'confirmed' },
      revision: 2,
    });
    expect(confirmed.docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: COURSE_PRICE_KZT,
      retainedAmount: COURSE_PRICE_KZT,
      settledAmount: COURSE_PRICE_KZT,
      writtenOffAmount: 0,
      outstandingAmount: 0,
    });
    expect(confirmed.docs.get(`courses/${courseId}`)?.data.capacity.availableSeats).toBe(
      availableSeats
    );
    expect(
      [...confirmed.docs.keys()].filter((path) => path.startsWith('resource_claims/'))
    ).toEqual(claimPaths);

    expect((await runCommands(executor).execute(fullEnvelope)).status).toBe('success');
    expect(executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.revision).toBe(
      2
    );
  });

  it('rejects manual confirmation while Payment is unpaid', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const result = await runCommands(executor).execute({
      kind: 'confirm_guest_course_enrollment',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-manual-confirm-unpaid',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(result.status).toBe('error');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('pending');
  });

  it('binds direct confirmation to the requested Enrollment and its deterministic Payment', async () => {
    const created = await createGuestEnrollment();
    const docs = cloneDocs(created.executor.snapshot());
    const requestedEnrollmentPath = `course_enrollments/${created.enrollmentId}`;
    const requestedEnrollment = docs[requestedEnrollmentPath]!;
    const foreignEnrollmentId = CourseEnrollmentIdSchema.parse(
      'course_enrollment_admin_guest_enroll_link_foreign'
    );
    const foreignPaymentId = paymentIdFromCourseEnrollmentId(foreignEnrollmentId);
    const originalPayment =
      docs[`payments/${paymentIdFromCourseEnrollmentId(created.enrollmentId)}`]!;

    docs[requestedEnrollmentPath] = {
      ...requestedEnrollment,
      paymentId: foreignPaymentId,
    };
    docs[`course_enrollments/${foreignEnrollmentId}`] = {
      ...requestedEnrollment,
      enrollmentId: foreignEnrollmentId,
      paymentId: foreignPaymentId,
    };
    docs[`payments/${foreignPaymentId}`] = {
      ...originalPayment,
      paymentId: foreignPaymentId,
      subjectId: foreignEnrollmentId,
      paidAmount: COURSE_PRICE_KZT,
      retainedAmount: COURSE_PRICE_KZT,
      settledAmount: COURSE_PRICE_KZT,
      outstandingAmount: 0,
      paymentStatus: 'paid',
    };

    const executor = createInMemoryCanonicalTransactionExecutor(docs);
    const result = await runCommands(executor).execute({
      kind: 'confirm_guest_course_enrollment',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-confirm-subject-mismatch',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { courseEnrollmentId: created.enrollmentId },
    });

    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('validation');
    expect(executor.snapshot().docs.get(requestedEnrollmentPath)?.data.lifecycle.status).toBe(
      'pending'
    );
    expect(
      executor.snapshot().docs.get(`course_enrollments/${foreignEnrollmentId}`)?.data.lifecycle
        .status
    ).toBe('pending');
  });

  it('confirms when a canonical price correction makes the required Payment fully satisfied', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const result = await runCommands(executor).execute({
      kind: 'adjust_service_price',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-price-satisfaction',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        newPrice: 0,
        reasonExplanation: 'Approved full scholarship',
      },
    });
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      price: 0,
      retainedAmount: 0,
      settledAmount: 0,
      writtenOffAmount: 0,
      outstandingAmount: 0,
    });
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('confirmed');
  });

  it('confirms when an audited compensating event fully funds the Payment', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const result = await runCommands(executor).execute({
      kind: 'record_financial_correction',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-compensating-satisfaction',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        correctionKind: 'compensating_event',
        paymentId,
        correctsEventId: MonetaryEventIdSchema.parse('monetary_event_guest_course_seed'),
        paymentEffect: {
          paidAmountDelta: COURSE_PRICE_KZT,
          settledAmountDelta: COURSE_PRICE_KZT,
          outstandingAmountDelta: -COURSE_PRICE_KZT,
        },
        expectedPaymentRevision: AggregateRevisionSchema.parse(1),
        reasonExplanation: 'Restore omitted external settlement evidence',
      },
    });
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: COURSE_PRICE_KZT,
      retainedAmount: COURSE_PRICE_KZT,
      settledAmount: COURSE_PRICE_KZT,
      writtenOffAmount: 0,
      outstandingAmount: 0,
    });
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('confirmed');
  });

  it('lets an Administrator cancel only an entirely unpaid pending guest enrollment', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const result = await runCommands(executor).execute({
      kind: 'resolve_course_enrollment_cancellation',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-cancel-unpaid',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        courseEnrollmentId: enrollmentId,
        decision: 'direct_cancel',
        refundAmount: 0,
        reasonExplanation: 'Guest did not pay before the reservation deadline',
      },
    });
    expect(result.status).toBe('success');

    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle).toMatchObject({
      status: 'cancelled',
      reasonCode: 'administrator_cancelled',
    });
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 0,
      refundedAmount: 0,
      writtenOffAmount: COURSE_PRICE_KZT,
      outstandingAmount: 0,
    });
    expect(snapshot.docs.get(`courses/${courseId}`)?.data.capacity.availableSeats).toBe(8);
    expect(
      [...snapshot.docs.entries()]
        .filter(([path]) => path.startsWith('resource_claims/'))
        .map(([, document]) => document.data.lifecycle.status)
    ).toEqual(['released', 'released']);

    await expect(
      runCommands(executor).execute({
        kind: 'record_provider_payment_event',
        context: {
          actor: accountCommandActor(adminAccountId),
          exercisedCapability: 'administrator',
          idempotencyKey: 'guest-course-late-payment-after-cancel',
          correlationId,
          source: 'admin_callable',
          expectedRevision: AggregateRevisionSchema.parse(2),
        },
        intent: {
          paymentId,
          amount: COURSE_PRICE_KZT,
          sourceKind: 'manual_external',
          manualReference: 'guest-course-late-payment-after-cancel-ref',
        },
      })
    ).resolves.toMatchObject({
      status: 'error',
      kind: 'record_provider_payment_event',
      correlationId,
      error: {
        code: 'validation',
        retryable: false,
        details: { field: 'payment', reason: 'unsupported' },
      },
    });
    // A rejected late payment must leave all domain state and financial history unchanged.
    expect(executor.snapshot().docs).toEqual(snapshot.docs);
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('cancelled');
  });

  it('does not invent a partial-payment guest cancellation policy', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    expect(
      (
        await runCommands(executor).execute({
          kind: 'record_provider_payment_event',
          context: {
            actor: accountCommandActor(adminAccountId),
            exercisedCapability: 'administrator',
            idempotencyKey: 'guest-course-partial-before-cancel',
            correlationId,
            source: 'admin_callable',
            expectedRevision: AggregateRevisionSchema.parse(1),
          },
          intent: {
            paymentId,
            amount: 10_000,
            sourceKind: 'manual_external',
            manualReference: 'guest-course-partial-before-cancel-ref',
          },
        })
      ).status
    ).toBe('success');

    const result = await runCommands(executor).execute({
      kind: 'resolve_course_enrollment_cancellation',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-course-reject-partial-cancel',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        courseEnrollmentId: enrollmentId,
        decision: 'direct_cancel',
        refundAmount: 0,
        reasonExplanation: 'Attempt unsupported partial-payment cancellation',
      },
    });
    expect(result.status).toBe('error');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('pending');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data.paidAmount).toBe(10_000);
  });
});

describe('link_guest_course_enrollment_to_account_as_administrator', () => {
  it('associates an existing managed Participant without recreating enrollment, Payment, or capacity', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const before = cloneDocs(executor.snapshot());
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const paymentBefore = before[`payments/${paymentId}`];
    const courseBefore = before[`courses/${courseId}`];
    const enrollmentBefore = before[`course_enrollments/${enrollmentId}`];

    const result = await runCommands(executor).execute(adminLinkEnvelope(enrollmentId));
    expect(result.status).toBe('success');

    const snapshot = executor.snapshot();
    const enrollment = snapshot.docs.get(`course_enrollments/${enrollmentId}`)?.data;
    expect(enrollment?.participantId).toBe(managedParticipantId);
    expect(enrollment?.guestAccountLink).toMatchObject({
      linkedAccountId: targetAccountId,
      linkedParticipantId: managedParticipantId,
    });
    expect(enrollment?.guestAccountLink?.credentialNonce).toBeUndefined();
    expect(enrollment?.attribution).toEqual(enrollmentBefore.attribution);
    expect(enrollment?.lifecycle).toEqual(enrollmentBefore.lifecycle);
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      price: paymentBefore.price,
      paidAmount: paymentBefore.paidAmount,
      paymentStatus: paymentBefore.paymentStatus,
      payerAccountId: targetAccountId,
    });
    expect(snapshot.docs.get(`courses/${courseId}`)?.data.capacity.availableSeats).toBe(
      courseBefore.capacity.availableSeats
    );
    expect(snapshot.docs.get(`participants/${guestParticipantId}`)?.data.management).toEqual({
      kind: 'unmanaged_guest',
    });
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('course_enrollments/')).length
    ).toBe(1);
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('participant_management/')).length
    ).toBe(2);
  });

  it('replays the same delivery exactly once and rejects a new relink attempt', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const envelope = adminLinkEnvelope(enrollmentId);
    const commands = runCommands(executor);
    expect((await commands.execute(envelope)).status).toBe('success');
    expect((await commands.execute(envelope)).status).toBe('success');
    expect(executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.revision).toBe(
      2
    );
    const relink = await commands.execute(
      adminLinkEnvelope(enrollmentId, {
        context: {
          actor: accountCommandActor(adminAccountId),
          exercisedCapability: 'administrator',
          idempotencyKey: 'admin-guest-enroll-link-02',
          correlationId,
          source: 'admin_callable',
          expectedRevision: AggregateRevisionSchema.parse(2),
        },
      })
    );
    expect(relink.status).toBe('error');
    if (relink.status === 'error') {
      expect(relink.error.code).toBe('validation');
    }
  });

  it('refuses stale revision and non-administrator actors', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const stale = await runCommands(executor).execute(
      adminLinkEnvelope(enrollmentId, {
        context: {
          actor: accountCommandActor(adminAccountId),
          exercisedCapability: 'administrator',
          idempotencyKey: 'admin-guest-enroll-link-stale',
          correlationId,
          source: 'admin_callable',
          expectedRevision: AggregateRevisionSchema.parse(9),
        },
      })
    );
    expect(stale.status).toBe('error');
    if (stale.status === 'error') {
      expect(stale.error.code).toBe('stale_version');
    }

    const owner = await runCommands(executor).execute(
      adminLinkEnvelope(enrollmentId, {
        context: {
          actor: accountCommandActor(targetAccountId),
          exercisedCapability: 'account_owner',
          idempotencyKey: 'admin-guest-enroll-link-owner',
          correlationId,
          source: 'client_callable',
          expectedRevision: AggregateRevisionSchema.parse(1),
        },
      })
    );
    expect(owner.status).toBe('error');
    if (owner.status === 'error') {
      expect(owner.error.code).toBe('forbidden');
    }
  });

  it('rejects disabled Account, archived/unmanaged Participant, and ended management', async () => {
    const disabled = await createGuestEnrollment({
      [`users/${targetAccountId}`]: AccountSchema.parse({
        ...seedAccount(targetAccountId),
        lifecycle: { status: 'disabled', disabledAt: decidedAt },
      }),
    });
    expect(
      (await runCommands(disabled.executor).execute(adminLinkEnvelope(disabled.enrollmentId)))
        .status
    ).toBe('error');

    const archived = await createGuestEnrollment({
      [`participants/${managedParticipantId}`]: {
        ...seedManaged(managedParticipantId, managementId, 'self').participant,
        lifecycle: { status: 'archived', archivedAt: decidedAt },
      },
    });
    expect(
      (await runCommands(archived.executor).execute(adminLinkEnvelope(archived.enrollmentId)))
        .status
    ).toBe('error');

    const unmanaged = await createGuestEnrollment({
      [`participants/${managedParticipantId}`]: {
        ...seedManaged(managedParticipantId, managementId, 'self').participant,
        management: { kind: 'unmanaged_guest' },
      },
    });
    const unmanagedResult = await runCommands(unmanaged.executor).execute(
      adminLinkEnvelope(unmanaged.enrollmentId)
    );
    expect(unmanagedResult.status).toBe('error');
    if (unmanagedResult.status === 'error') {
      expect(unmanagedResult.error.code).toBe('forbidden');
    }

    const ended = await createGuestEnrollment({
      [`participant_management/${managementId}`]: {
        ...seedManaged(managedParticipantId, managementId, 'self').management,
        status: 'ended',
        endedAt: decidedAt,
      },
    });
    const endedResult = await runCommands(ended.executor).execute(
      adminLinkEnvelope(ended.enrollmentId)
    );
    expect(endedResult.status).toBe('error');
    if (endedResult.status === 'error') {
      expect(endedResult.error.code).toBe('forbidden');
    }
  });

  it('fails closed when Attendance exists or the course has started', async () => {
    const created = await createGuestEnrollment();
    const withAttendance = createInMemoryCanonicalTransactionExecutor({
      ...cloneDocs(created.executor.snapshot()),
      [`course_enrollments/${created.enrollmentId}`]: {
        ...created.executor.snapshot().docs.get(`course_enrollments/${created.enrollmentId}`)!.data,
        attendanceSummary: {
          recordedDayCount: 1,
          presentDayCount: 1,
          absentDayCount: 0,
          projectionRevision: 1,
        },
      },
    });
    const attendanceResult = await runCommands(withAttendance).execute(
      adminLinkEnvelope(created.enrollmentId)
    );
    expect(attendanceResult.status).toBe('error');
    if (attendanceResult.status === 'error') {
      expect(attendanceResult.error.code).toBe('invalid_transition');
    }

    const started = await runCommands(created.executor, '2026-02-01T03:00:00.000Z').execute(
      adminLinkEnvelope(created.enrollmentId)
    );
    expect(started.status).toBe('error');
    if (started.status === 'error') {
      expect(started.error.code).toBe('invalid_transition');
    }
  });

  it('forbids self-service credential linking after an Admin identity link', async () => {
    const { executor, enrollmentId, credential } = await createGuestEnrollment();
    expect(credential).toBeDefined();
    expect((await runCommands(executor).execute(adminLinkEnvelope(enrollmentId))).status).toBe(
      'success'
    );
    const selfService = await runCommands(executor).execute({
      kind: 'link_guest_course_enrollment_to_account',
      context: {
        actor: accountCommandActor(targetAccountId),
        exercisedCapability: 'account_owner',
        idempotencyKey: 'self-service-after-admin-enroll',
        correlationId,
        source: 'client_callable',
        expectedRevision: AggregateRevisionSchema.parse(2),
      },
      intent: {
        enrollmentId,
        guestLinkCredential: {
          nonce: credential!.nonce,
          signature: credential!.signature,
        },
        participantTarget: { kind: 'existing_managed', participantId: managedParticipantId },
      },
    });
    expect(selfService.status).toBe('error');
    if (selfService.status === 'error') {
      expect(selfService.error.code).toBe('validation');
    }
  });

  it('links a parent_guardian managed Participant', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment();
    const result = await runCommands(executor).execute(
      adminLinkEnvelope(enrollmentId, {
        intent: {
          enrollmentId,
          targetAccountId,
          targetParticipantId: dependentParticipantId,
          reasonExplanation: 'Guest is the existing dependent',
        },
      })
    );
    expect(result.status).toBe('success');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.participantId
    ).toBe(dependentParticipantId);
  });
});

describe('guest course enrollment transfer notification recipients', () => {
  const courseIdB = CourseIdSchema.parse('course_admin_guest_enroll_link_02');
  const courseDayBId = CourseDayIdSchema.parse('course_day_admin_guest_enroll_link_b01');
  const dayBStart = timestampFromDate(new Date('2026-02-03T03:00:00.000Z'));
  const dayBEnd = timestampFromDate(new Date('2026-02-03T05:00:00.000Z'));

  type OutboxDoc = { recipient: { kind: string; id: string }; channel: string; templateId: string };

  function courseBDocs() {
    const audit = {
      createdByCommandId: 'command_seed_course_b',
      lastChangedByCommandId: 'command_seed_course_b',
      correlationId,
    };
    return {
      [`courses/${courseIdB}`]: {
        courseId: courseIdB,
        title: 'Admin Enrollment Link Course B',
        price: COURSE_PRICE_KZT,
        capacity: { totalSeats: 8, availableSeats: 8 },
        instructorRosterIds: [instructorId],
        startAt: dayBStart,
        scheduleProjection: {
          courseDayCount: 1,
          finalCourseDayEndsAt: dayBEnd,
          courseScheduleRevision: 1,
        },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit,
      },
      [`courses/${courseIdB}/days/${courseDayBId}`]: {
        courseId: courseIdB,
        courseDayId: courseDayBId,
        dayOrder: 1,
        interval: { startsAt: dayBStart, endsAt: dayBEnd },
        timeZone: 'Asia/Almaty',
        actualInstructorIds: [instructorId],
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit,
      },
    };
  }

  function revisionOf(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
    path: string
  ) {
    return AggregateRevisionSchema.parse(executor.snapshot().docs.get(path)?.data.revision);
  }

  async function payInFull(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
    enrollmentId: ReturnType<typeof courseEnrollmentIdFromCommandParticipant>
  ) {
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);
    const result = await runCommands(executor).execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: `guest-transfer-pay-${enrollmentId}`,
        correlationId,
        source: 'admin_callable',
        expectedRevision: revisionOf(executor, `payments/${paymentId}`),
      },
      intent: {
        paymentId,
        amount: COURSE_PRICE_KZT,
        sourceKind: 'manual_external',
        manualReference: `guest-transfer-pay-ref-${enrollmentId}`,
      },
    });
    expect(result.status, JSON.stringify(result)).toBe('success');
    expect(
      executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.lifecycle.status
    ).toBe('confirmed');
  }

  async function transfer(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
    enrollmentId: ReturnType<typeof courseEnrollmentIdFromCommandParticipant>
  ) {
    const result = await runCommands(executor, '2026-01-25T00:00:00.000Z').execute({
      kind: 'transfer_course_enrollment',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: `guest-transfer-${enrollmentId}`,
        correlationId,
        source: 'admin_callable',
        expectedRevision: revisionOf(executor, `course_enrollments/${enrollmentId}`),
      },
      intent: {
        courseEnrollmentId: enrollmentId,
        targetCourseId: courseIdB,
        reasonExplanation: 'Guest transfer recipient regression',
      },
    });
    expect(result.status, JSON.stringify(result)).toBe('success');
    expect(executor.snapshot().docs.get(`course_enrollments/${enrollmentId}`)?.data.courseId).toBe(
      courseIdB
    );
  }

  function transferObligations(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>
  ) {
    return [...executor.snapshot().docs.entries()]
      .filter(([path]) => path.startsWith('domain_outbox/'))
      .map(([, doc]) => doc.data as OutboxDoc)
      .filter((doc) => doc.templateId === 'course_enrollment_transferred');
  }

  it('does not address an unlinked guest transfer to the administrator or an aggregate id', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment(courseBDocs());
    await payInFull(executor, enrollmentId);

    await transfer(executor, enrollmentId);

    expect(transferObligations(executor)).toEqual([]);
    const inAppNonAccount = [...executor.snapshot().docs.entries()]
      .filter(([path]) => path.startsWith('domain_outbox/'))
      .map(([, doc]) => doc.data as OutboxDoc)
      .filter((doc) => doc.channel === 'in_app' && doc.recipient.kind !== 'account');
    expect(inAppNonAccount).toEqual([]);
  });

  it('addresses a linked guest dependent transfer to the current managing account', async () => {
    const { executor, enrollmentId } = await createGuestEnrollment(courseBDocs());
    const link = await runCommands(executor).execute(
      adminLinkEnvelope(enrollmentId, {
        intent: {
          enrollmentId,
          targetAccountId,
          targetParticipantId: dependentParticipantId,
          reasonExplanation: 'Guest is the existing dependent',
        },
      })
    );
    expect(link.status, JSON.stringify(link)).toBe('success');
    await payInFull(executor, enrollmentId);

    await transfer(executor, enrollmentId);

    expect(transferObligations(executor).map((doc) => doc.recipient)).toEqual([
      { kind: 'account', id: targetAccountId },
    ]);
  });
});
