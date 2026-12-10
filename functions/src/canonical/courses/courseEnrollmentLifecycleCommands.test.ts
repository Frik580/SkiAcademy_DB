import { describe, expect, it } from 'vitest';
import {
  AccountIdSchema,
  AccountSchema,
  AggregateRevisionSchema,
  CorrelationIdSchema,
  CourseDayIdSchema,
  CourseEnrollmentIdSchema,
  CourseIdSchema,
  InstructorIdSchema,
  ParticipantIdSchema,
  ParticipantManagementIdSchema,
  WalletSchema,
  activityLogIdFromCommandId,
  courseEnrollmentIdFromCommandParticipant,
  paymentIdFromCourseEnrollmentId,
  resolveCommandIdempotencyIdentity,
  timestampFromDate,
  accountCommandActor,
  type CommandEnvelope,
  type CourseEnrollmentId,
} from '@ski-academy/shared-domain';
import { createAuthoritativeCommandClock } from '../commands/commandClock';
import { createProductionCanonicalCommands } from '../commands/canonicalCommands';
import { createInMemoryCanonicalTransactionExecutor } from '../transactions';

const correlationId = CorrelationIdSchema.parse('correlation_course_lifecycle_cmd_01');
const accountId = AccountIdSchema.parse('account_course_lifecycle_cmd_01');
const participantId = ParticipantIdSchema.parse('participant_course_lifecycle_cmd_01');
const managementId = ParticipantManagementIdSchema.parse('management_course_lifecycle_cmd_01');
const instructorId = InstructorIdSchema.parse('instructor_course_lifecycle_cmd_01');
const courseId = CourseIdSchema.parse('course_course_lifecycle_cmd_01');
const courseDayId = CourseDayIdSchema.parse('course_day_lifecycle_cmd_01');
const COURSE_PRICE_KZT = 50_000;
const decidedAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const dayOneStart = timestampFromDate(new Date('2026-02-01T03:00:00.000Z'));
const dayOneEnd = timestampFromDate(new Date('2026-02-01T05:00:00.000Z'));

function environment(at = '2026-01-01T00:00:00.000Z') {
  return { clock: createAuthoritativeCommandClock(new Date(at)) };
}

function accountContext(idempotencyKey: string) {
  return {
    actor: accountCommandActor(accountId),
    exercisedCapability: 'account_owner' as const,
    idempotencyKey,
    correlationId,
    source: 'client_callable' as const,
    calendarInput: {
      localDate: '2026-02-01',
      localTime: '09:00',
      durationMinutes: 120,
    },
    timezone: 'Asia/Almaty' as const,
  };
}

function baseFixture() {
  return {
    [`users/${accountId}`]: AccountSchema.parse({
      accountId,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId,
      },
    }),
    [`participants/${participantId}`]: {
      participantId,
      displayName: 'Lifecycle Cmd Participant',
      age: { kind: 'age_years', years: 20 },
      skillLevel: 'beginner',
      discipline: 'ski',
      management: { kind: 'managed', participantManagementId: managementId },
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId,
      },
    },
    [`participant_management/${managementId}`]: {
      participantManagementId: managementId,
      participantId,
      accountId,
      role: 'owner',
      authority: 'self',
      status: 'active',
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId,
      },
    },
    [`instructors/${instructorId}`]: {
      id: instructorId,
      name: 'Lifecycle Instructor',
      pricePerHourKZT: 12_000,
      isAvailable: true,
    },
    [`users/${accountId}/wallet/state`]: WalletSchema.parse({
      accountId,
      currency: 'KZT',
      balance: 100_000,
      revision: 1,
      eventRevision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
    }),
    [`courses/${courseId}`]: {
      courseId,
      title: 'Lifecycle Command Course',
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
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId,
      },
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
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId,
      },
    },
  };
}

describe('course enrollment lifecycle commands', () => {
  it('rejects non-system attempts to expire guest course reservations before any read or write', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const commands = createProductionCanonicalCommands(
      environment('2026-01-02T00:00:00.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'expire_guest_reservation',
      context: {
        ...accountContext('unauthorized-course-expiry'),
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        courseEnrollmentId: CourseEnrollmentIdSchema.parse('enrollment_unauthorized_course_expiry'),
      },
    });

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('forbidden');
    }
    expect(
      executor.snapshot().docs.has('course_enrollments/enrollment_unauthorized_course_expiry')
    ).toBe(false);
  });

  it('does not duplicate cancellation writes when the transaction callback retries', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture(), {
      simulateRetry: true,
    });
    const createCommands = createProductionCanonicalCommands(environment(), executor);
    const createEnvelope: CommandEnvelope<'create_course_enrollments'> = {
      kind: 'create_course_enrollments',
      context: accountContext('lifecycle-retry-create'),
      intent: { courseId, participantIds: [participantId] },
    };
    const createResult = await createCommands.execute(createEnvelope);
    expect(createResult.status).toBe('success');

    const identity = resolveCommandIdempotencyIdentity(createEnvelope);
    const enrollmentId = courseEnrollmentIdFromCommandParticipant({
      commandId: identity.commandKey,
      participantId,
    }) as CourseEnrollmentId;
    const paymentId = paymentIdFromCourseEnrollmentId(enrollmentId);

    const cancelCommands = createProductionCanonicalCommands(
      environment('2026-01-15T00:00:00.000Z'),
      executor
    );
    const cancelResult = await cancelCommands.execute({
      kind: 'request_course_enrollment_cancellation',
      context: {
        ...accountContext('lifecycle-retry-cancel'),
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(cancelResult.status).toBe('success');

    const snapshot = executor.snapshot();
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('course_enrollments/')).length
    ).toBe(1);
    expect([...snapshot.docs.keys()].filter((path) => path.startsWith('payments/')).length).toBe(1);
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('monetary_events/')).length
    ).toBe(2);
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data.refundedAmount).toBe(COURSE_PRICE_KZT);
    expect(snapshot.docs.get(`courses/${courseId}`)?.data.capacity.availableSeats).toBe(8);
  });
});

describe('course enrollment lifecycle notification recipient ownership', () => {
  const adminAccountId = AccountIdSchema.parse('account_course_lifecycle_cmd_admin');
  const parentAccountId = AccountIdSchema.parse('account_course_lifecycle_cmd_parent');
  const newManagerAccountId = AccountIdSchema.parse('account_course_lifecycle_cmd_new_manager');
  const dependentParticipantId = ParticipantIdSchema.parse('participant_course_lifecycle_cmd_dep');
  const dependentManagementId = ParticipantManagementIdSchema.parse(
    'management_course_lifecycle_cmd_dep'
  );
  const replacementManagementId = ParticipantManagementIdSchema.parse(
    'management_course_lifecycle_cmd_replacement'
  );
  const courseIdB = CourseIdSchema.parse('course_course_lifecycle_cmd_02');
  const courseDayBId = CourseDayIdSchema.parse('course_day_lifecycle_cmd_b01');
  const dayBStart = timestampFromDate(new Date('2026-02-03T03:00:00.000Z'));
  const dayBEnd = timestampFromDate(new Date('2026-02-03T05:00:00.000Z'));

  type OutboxDoc = {
    recipient: { kind: string; id: string };
    channel: string;
    templateId: string;
    renderInputs: Record<string, unknown>;
  };

  function seedAccount(id: typeof accountId) {
    return AccountSchema.parse({
      accountId: id,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId,
      },
    });
  }

  function seedAudit() {
    return {
      createdByCommandId: 'command_seed',
      lastChangedByCommandId: 'command_seed',
      correlationId,
    };
  }

  function seedManagement(input: {
    managementId: typeof managementId;
    participantId: typeof participantId;
    accountId: typeof accountId;
    authority: 'self' | 'parent_guardian';
    status?: 'active' | 'ended';
  }) {
    return {
      participantManagementId: input.managementId,
      participantId: input.participantId,
      accountId: input.accountId,
      role: 'owner',
      authority: input.authority,
      status: input.status ?? 'active',
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: seedAudit(),
    };
  }

  function recipientFixture() {
    return {
      ...baseFixture(),
      [`users/${adminAccountId}`]: seedAccount(adminAccountId),
      [`users/${parentAccountId}`]: seedAccount(parentAccountId),
      [`users/${newManagerAccountId}`]: seedAccount(newManagerAccountId),
      [`users/${parentAccountId}/wallet/state`]: WalletSchema.parse({
        accountId: parentAccountId,
        currency: 'KZT',
        balance: 100_000,
        revision: 1,
        eventRevision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
      }),
      [`participants/${dependentParticipantId}`]: {
        participantId: dependentParticipantId,
        displayName: 'Lifecycle Cmd Dependent',
        age: { kind: 'age_years', years: 10 },
        skillLevel: 'beginner',
        discipline: 'ski',
        management: { kind: 'managed', participantManagementId: dependentManagementId },
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: seedAudit(),
      },
      [`participant_management/${dependentManagementId}`]: seedManagement({
        managementId: dependentManagementId,
        participantId: dependentParticipantId,
        accountId: parentAccountId,
        authority: 'parent_guardian',
      }),
      [`courses/${courseIdB}`]: {
        courseId: courseIdB,
        title: 'Lifecycle Command Course B',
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
        audit: seedAudit(),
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
        audit: seedAudit(),
      },
    };
  }

  function clientContext(
    idempotencyKey: string,
    actorAccountId: typeof accountId,
    capability: 'account_owner' | 'parent_guardian'
  ) {
    return {
      ...accountContext(idempotencyKey),
      actor: accountCommandActor(actorAccountId),
      exercisedCapability: capability,
    };
  }

  function outboxDocs(executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>) {
    return [...executor.snapshot().docs.entries()]
      .filter(([path]) => path.startsWith('domain_outbox/'))
      .map(([, doc]) => doc.data as OutboxDoc);
  }

  async function createEnrollment(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
    input: {
      idempotencyKey: string;
      actorAccountId: typeof accountId;
      capability: 'account_owner' | 'parent_guardian';
      participantId: typeof participantId;
    }
  ): Promise<CourseEnrollmentId> {
    const envelope: CommandEnvelope<'create_course_enrollments'> = {
      kind: 'create_course_enrollments',
      context: clientContext(input.idempotencyKey, input.actorAccountId, input.capability),
      intent: { courseId, participantIds: [input.participantId] },
    };
    const result = await createProductionCanonicalCommands(environment(), executor).execute(
      envelope
    );
    expect(result.status, JSON.stringify(result)).toBe('success');
    return courseEnrollmentIdFromCommandParticipant({
      commandId: resolveCommandIdempotencyIdentity(envelope).commandKey,
      participantId: input.participantId,
    }) as CourseEnrollmentId;
  }

  function transferEnvelope(
    enrollmentId: CourseEnrollmentId,
    idempotencyKey: string
  ): CommandEnvelope<'transfer_course_enrollment'> {
    return {
      kind: 'transfer_course_enrollment',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey,
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        courseEnrollmentId: enrollmentId,
        targetCourseId: courseIdB,
        reasonExplanation: 'Recipient ownership regression transfer',
      },
    };
  }

  function transferObligations(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>
  ) {
    return outboxDocs(executor).filter((doc) => doc.templateId === 'course_enrollment_transferred');
  }

  it('routes an administrator transfer to the managing account, not the administrator actor', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(recipientFixture());
    const enrollmentId = await createEnrollment(executor, {
      idempotencyKey: 'recipient-admin-transfer-create',
      actorAccountId: accountId,
      capability: 'account_owner',
      participantId,
    });
    const envelope = transferEnvelope(enrollmentId, 'recipient-admin-transfer');

    const result = await createProductionCanonicalCommands(
      environment('2026-01-25T00:00:00.000Z'),
      executor
    ).execute(envelope);
    expect(result.status, JSON.stringify(result)).toBe('success');

    expect(transferObligations(executor)).toEqual([
      expect.objectContaining({
        recipient: { kind: 'account', id: accountId },
        channel: 'in_app',
        renderInputs: {
          courseEnrollmentId: enrollmentId,
          sourceCourseId: courseId,
          targetCourseId: courseIdB,
        },
      }),
    ]);
    const recipientIds = outboxDocs(executor).map((doc) => doc.recipient.id);
    expect(recipientIds).not.toContain(adminAccountId);
    expect(recipientIds).not.toContain(enrollmentId);

    const commandKey = resolveCommandIdempotencyIdentity(envelope).commandKey;
    expect(
      executor.snapshot().docs.get(`activity_logs/${activityLogIdFromCommandId(commandKey)}`)?.data
        .actor
    ).toMatchObject({ kind: 'account', accountId: adminAccountId });

    const afterFirst = executor.snapshot();
    const replay = await createProductionCanonicalCommands(
      environment('2026-01-25T00:00:00.000Z'),
      executor
    ).execute(envelope);
    expect(replay.status).toBe('success');
    expect(executor.snapshot()).toEqual(afterFirst);
  });

  it('routes an administrator transfer of a dependent to the parent_guardian account', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(recipientFixture());
    const enrollmentId = await createEnrollment(executor, {
      idempotencyKey: 'recipient-dependent-transfer-create',
      actorAccountId: parentAccountId,
      capability: 'parent_guardian',
      participantId: dependentParticipantId,
    });

    const result = await createProductionCanonicalCommands(
      environment('2026-01-25T00:00:00.000Z'),
      executor
    ).execute(transferEnvelope(enrollmentId, 'recipient-dependent-transfer'));
    expect(result.status, JSON.stringify(result)).toBe('success');

    expect(transferObligations(executor).map((doc) => doc.recipient)).toEqual([
      { kind: 'account', id: parentAccountId },
    ]);
    const recipientIds = outboxDocs(executor).map((doc) => doc.recipient.id);
    expect(recipientIds).not.toContain(dependentParticipantId);
    expect(recipientIds).not.toContain(adminAccountId);
  });

  it('routes an administrator transfer to the current manager when it differs from the payer', async () => {
    const original = createInMemoryCanonicalTransactionExecutor(recipientFixture());
    const enrollmentId = await createEnrollment(original, {
      idempotencyKey: 'recipient-manager-change-create',
      actorAccountId: accountId,
      capability: 'account_owner',
      participantId,
    });
    const docs: Record<string, Record<string, unknown>> = {};
    for (const [path, document] of original.snapshot().docs) {
      docs[path] = { ...(document.data as Record<string, unknown>) };
    }
    expect(docs[`course_enrollments/${enrollmentId}`]?.payerAccountId).toBe(accountId);
    docs[`participant_management/${managementId}`] = seedManagement({
      managementId,
      participantId,
      accountId,
      authority: 'self',
      status: 'ended',
    });
    docs[`participant_management/${replacementManagementId}`] = seedManagement({
      managementId: replacementManagementId,
      participantId,
      accountId: newManagerAccountId,
      authority: 'self',
    });
    docs[`participants/${participantId}`] = {
      ...docs[`participants/${participantId}`],
      management: { kind: 'managed', participantManagementId: replacementManagementId },
    };
    const executor = createInMemoryCanonicalTransactionExecutor(docs);

    const result = await createProductionCanonicalCommands(
      environment('2026-01-25T00:00:00.000Z'),
      executor
    ).execute(transferEnvelope(enrollmentId, 'recipient-manager-change-transfer'));
    expect(result.status, JSON.stringify(result)).toBe('success');

    expect(transferObligations(executor).map((doc) => doc.recipient)).toEqual([
      { kind: 'account', id: newManagerAccountId },
    ]);
  });

  it('keeps parent_guardian client cancellation addressed to the authorized managing account', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(recipientFixture());
    const enrollmentId = await createEnrollment(executor, {
      idempotencyKey: 'recipient-dependent-cancel-create',
      actorAccountId: parentAccountId,
      capability: 'parent_guardian',
      participantId: dependentParticipantId,
    });

    const result = await createProductionCanonicalCommands(
      environment('2026-01-15T00:00:00.000Z'),
      executor
    ).execute({
      kind: 'request_course_enrollment_cancellation',
      context: {
        ...clientContext('recipient-dependent-cancel', parentAccountId, 'parent_guardian'),
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(result.status, JSON.stringify(result)).toBe('success');

    const cancellation = outboxDocs(executor).filter(
      (doc) => doc.templateId !== 'course_enrollment_created'
    );
    expect(cancellation.map((doc) => doc.recipient)).toEqual([
      { kind: 'account', id: parentAccountId },
    ]);
  });

  it('rejects an administrator acting through the client cancellation command', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(recipientFixture());
    const enrollmentId = await createEnrollment(executor, {
      idempotencyKey: 'recipient-admin-client-cancel-create',
      actorAccountId: accountId,
      capability: 'account_owner',
      participantId,
    });
    const before = executor.snapshot();

    const result = await createProductionCanonicalCommands(
      environment('2026-01-15T00:00:00.000Z'),
      executor
    ).execute({
      kind: 'request_course_enrollment_cancellation',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'recipient-admin-client-cancel',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { courseEnrollmentId: enrollmentId },
    });
    expect(result.status).toBe('error');
    expect(executor.snapshot()).toEqual(before);
  });
});
