import { describe, expect, it } from 'vitest';
import {
  AccountIdSchema,
  AccountSchema,
  AggregateRevisionSchema,
  AttendanceSchema,
  BookingIdSchema,
  CorrelationIdSchema,
  InstructorIdSchema,
  ParticipantIdSchema,
  ParticipantManagementIdSchema,
  WalletSchema,
  INDIVIDUAL_BOOKING_CLIENT_CANCELLATION_WINDOW_MS,
  addMillisecondsToCanonicalTimestamp,
  activityLogIdFromCommandId,
  attendanceIdFromBookingIdentity,
  ATTENDANCE_IDENTITY_STRATEGY_VERSION,
  initialBookingOccurrenceIdFromBookingId,
  monetaryEventIdFromCommandEffect,
  paymentIdFromBookingId,
  resolveCommandIdempotencyIdentity,
  canonicalTimestampToEpochMs,
  timestampFromDate,
  accountCommandActor,
  type CommandEnvelope,
} from '@ski-academy/shared-domain';
import { createAuthoritativeCommandClock } from '../commands/commandClock';
import { createProductionCanonicalCommands } from '../commands/canonicalCommands';
import { createInMemoryCanonicalTransactionExecutor } from '../transactions';

const correlationId = CorrelationIdSchema.parse('correlation_cancel_cmd_01');
const accountId = AccountIdSchema.parse('account_cancel_cmd_01');
const adminAccountId = AccountIdSchema.parse('account_cancel_admin_01');
const participantId = ParticipantIdSchema.parse('participant_cancel_cmd_01');
const participantTwoId = ParticipantIdSchema.parse('participant_cancel_cmd_02');
const managementId = ParticipantManagementIdSchema.parse('management_cancel_cmd_01');
const managementTwoId = ParticipantManagementIdSchema.parse('management_cancel_cmd_02');
const instructorId = InstructorIdSchema.parse('instructor_cancel_cmd_01');
const bookingId = BookingIdSchema.parse('booking_cancel_cmd_01');
const paymentId = paymentIdFromBookingId(bookingId);
const occurrenceId = initialBookingOccurrenceIdFromBookingId(bookingId);
const decidedAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const lessonEndsAt = timestampFromDate(new Date('2026-01-15T10:00:00.000Z'));

function environment(at: string) {
  return { clock: createAuthoritativeCommandClock(new Date(at)) };
}

function accountContext(
  capability: 'account_owner' | 'administrator',
  actorAccountId = accountId,
  idempotencyKey = `idem-${Math.random().toString(36).slice(2, 10)}`,
  expectedRevision?: number
) {
  return {
    actor: accountCommandActor(actorAccountId),
    exercisedCapability: capability,
    idempotencyKey,
    correlationId,
    source:
      capability === 'administrator' ? ('admin_callable' as const) : ('client_callable' as const),
    ...(expectedRevision === undefined
      ? {}
      : { expectedRevision: AggregateRevisionSchema.parse(expectedRevision) }),
    calendarInput: {
      localDate: '2026-01-15',
      localTime: '09:00',
      durationMinutes: 60,
    },
    timezone: 'Asia/Almaty' as const,
  };
}

function seedBase() {
  return {
    [`users/${accountId}`]: AccountSchema.parse({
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
    }),
    [`users/${adminAccountId}`]: AccountSchema.parse({
      accountId: adminAccountId,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_admin',
        lastChangedByCommandId: 'command_seed_admin',
        correlationId,
      },
    }),
    [`participants/${participantId}`]: {
      participantId,
      displayName: 'Cancel Participant',
      age: { kind: 'age_years', years: 20 },
      skillLevel: 'intermediate',
      discipline: 'ski',
      management: { kind: 'managed', participantManagementId: managementId },
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_participant',
        lastChangedByCommandId: 'command_seed_participant',
        correlationId,
      },
    },
    [`participants/${participantTwoId}`]: {
      participantId: participantTwoId,
      displayName: 'Cancel Participant Two',
      age: { kind: 'age_years', years: 18 },
      skillLevel: 'intermediate',
      discipline: 'ski',
      management: { kind: 'managed', participantManagementId: managementTwoId },
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_participant_two',
        lastChangedByCommandId: 'command_seed_participant_two',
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
        createdByCommandId: 'command_seed_management',
        lastChangedByCommandId: 'command_seed_management',
        correlationId,
      },
    },
    [`participant_management/${managementTwoId}`]: {
      participantManagementId: managementTwoId,
      participantId: participantTwoId,
      accountId,
      role: 'owner',
      authority: 'self',
      status: 'active',
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_management_two',
        lastChangedByCommandId: 'command_seed_management_two',
        correlationId,
      },
    },
    [`instructors/${instructorId}`]: {
      id: instructorId,
      name: 'Coach Cancel',
      pricePerHourKZT: 12_000,
      isAvailable: true,
    },
    [`users/${accountId}/wallet/state`]: WalletSchema.parse({
      accountId,
      currency: 'KZT',
      balance: 50_000,
      revision: 1,
      eventRevision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
    }),
    'lesson_pricing_settings/lesson_booking': {
      settingsId: 'lesson_booking',
      additionalParticipantSurchargePerHourKzt: 6_000,
      maxParticipantsPerLesson: 4,
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_pricing',
        lastChangedByCommandId: 'command_seed_pricing',
        correlationId,
      },
    },
  };
}

function forkExecutor(
  executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
  extra: Record<string, Record<string, unknown>> = {}
) {
  const docs = Object.fromEntries(
    [...executor.snapshot().docs.entries()].map(([path, doc]) => [
      path,
      doc.data as Record<string, unknown>,
    ])
  );
  return createInMemoryCanonicalTransactionExecutor({ ...docs, ...extra });
}

function cancellationRecipients(
  executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>
) {
  return [...executor.snapshot().docs.entries()]
    .filter(([path]) => path.startsWith('domain_outbox/'))
    .map(([, doc]) => doc.data as { templateId: string; recipient: { kind: string; id: string } })
    .filter((doc) =>
      [
        'booking_cancelled',
        'booking_pending_cancellation',
        'booking_cancellation_withdrawn',
      ].includes(doc.templateId)
    )
    .map((doc) => ({ templateId: doc.templateId, recipient: doc.recipient }));
}

function isoFromTimestamp(timestamp: { seconds: number; nanoseconds: number }) {
  return new Date(canonicalTimestampToEpochMs(timestamp)).toISOString();
}

async function createConfirmedBooking(
  executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
  participantIds = [participantId],
  capability: 'account_owner' | 'parent_guardian' = 'account_owner'
) {
  const commands = createProductionCanonicalCommands(
    environment('2026-01-01T00:00:00.000Z'),
    executor
  );
  const result = await commands.execute({
    kind: 'create_confirmed_booking',
    context: accountContext(capability, accountId, 'create-booking-01'),
    intent: { bookingId, instructorId, participantIds },
  });
  expect(result.status).toBe('success');
}

function requestCancellationEnvelope(
  idempotencyKey: string,
  expectedRevision = 1
): CommandEnvelope<'request_booking_cancellation'> {
  return {
    kind: 'request_booking_cancellation',
    context: accountContext('account_owner', accountId, idempotencyKey, expectedRevision),
    intent: { bookingId },
  };
}

describe('booking cancellation commands', () => {
  it.each([{}, { startDate: '2026-02-01', endDate: '2026-04-15' }])(
    'keeps existing booking and cancellation available after season becomes %j',
    async (season) => {
      const original = createInMemoryCanonicalTransactionExecutor(seedBase());
      await createConfirmedBooking(original);
      const docs = Object.fromEntries(
        [...original.snapshot().docs].map(([path, doc]) => [path, doc.data])
      );
      const executor = createInMemoryCanonicalTransactionExecutor({
        ...docs,
        'resort_data/config': { season },
      });
      expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
        'confirmed'
      );
      const commands = createProductionCanonicalCommands(
        environment('2026-01-02T00:00:00.000Z'),
        executor
      );
      expect(
        (await commands.execute(requestCancellationEnvelope('cancel-after-season-change'))).status
      ).toBe('success');
      expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
        'cancelled'
      );
    }
  );

  it('cancels the entire multi-participant party and releases its occurrence claims', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor, [participantId, participantTwoId]);
    const startsAt = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.occurrence
      .interval.startsAt;
    const requestAt = addMillisecondsToCanonicalTimestamp(
      startsAt,
      -INDIVIDUAL_BOOKING_CLIENT_CANCELLATION_WINDOW_MS
    );
    const commands = createProductionCanonicalCommands(
      environment(isoFromTimestamp(requestAt)),
      executor
    );
    expect((await commands.execute(requestCancellationEnvelope('cancel-party-01'))).status).toBe(
      'success'
    );
    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.party.participantIds).toEqual([
      participantId,
      participantTwoId,
    ]);
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe('cancelled');
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data.refundedAmount).toBe(18_000);
    const claims = [...snapshot.docs.entries()].filter(([path]) =>
      path.startsWith('resource_claims/')
    );
    expect(claims).toHaveLength(3);
    expect(claims.every(([, doc]) => doc.data.lifecycle?.status === 'released')).toBe(true);
    expect(cancellationRecipients(executor)).toEqual([
      { templateId: 'booking_cancelled', recipient: { kind: 'account', id: accountId } },
    ]);
  });

  it('cancels with full refund when >=24h before start', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const startsAt = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.occurrence
      .interval.startsAt;
    const requestAt = addMillisecondsToCanonicalTimestamp(
      startsAt,
      -INDIVIDUAL_BOOKING_CLIENT_CANCELLATION_WINDOW_MS
    );
    const commands = createProductionCanonicalCommands(
      environment(isoFromTimestamp(requestAt)),
      executor
    );
    const envelope = requestCancellationEnvelope('cancel-direct-01');
    const result = await commands.execute(envelope);
    expect(result.status).toBe('success');
    expect(result.status === 'success' ? result.payload : undefined).toMatchObject({
      lifecycleStatus: 'cancelled',
      adminLessonBookingsRevision: 2,
      adminPlannerRevision: 2,
    });

    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe('cancelled');
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data.refundedAmount).toBe(12_000);
    expect(snapshot.docs.get(`users/${accountId}/wallet/state`)?.data.balance).toBe(50_000);
    const claims = [...snapshot.docs.entries()].filter(([path]) =>
      path.startsWith('resource_claims/')
    );
    expect(claims.length).toBe(2);
    expect(claims.every(([, doc]) => doc.data.lifecycle?.status === 'released')).toBe(true);

    const identity = resolveCommandIdempotencyIdentity(envelope);
    expect(
      snapshot.docs.has(`activity_logs/${activityLogIdFromCommandId(identity.commandKey)}`)
    ).toBe(true);
    expect(
      snapshot.docs.has(
        `monetary_events/${monetaryEventIdFromCommandEffect(identity.commandKey, 0)}`
      )
    ).toBe(true);

    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('monetary_events/')).length
    ).toBe(2);

    const replay = await commands.execute(envelope);
    expect(replay.status).toBe('success');
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('monetary_events/')).length
    ).toBe(2);
  });

  it('creates pending_cancellation inside 24h without refund', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    const result = await commands.execute(requestCancellationEnvelope('cancel-pending-01'));
    expect(result.status).toBe('success');
    expect(result.status === 'success' ? result.payload : undefined).toMatchObject({
      lifecycleStatus: 'pending_cancellation',
      adminLessonBookingsRevision: 2,
      adminPlannerRevision: 2,
    });

    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'pending_cancellation'
    );
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data.refundedAmount).toBe(0);
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('resource_claims/')).length
    ).toBe(2);
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('admin_issues/')).length
    ).toBe(1);
  });

  it('allows an administrator to directly cancel a confirmed lesson with captured revisions', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T12:00:00.000Z'),
      executor
    );

    const result = await commands.execute({
      kind: 'resolve_booking_cancellation',
      context: accountContext('administrator', adminAccountId, 'admin-direct-cancel-01', 1),
      intent: {
        bookingId,
        decision: 'direct_cancel',
        refundAmount: 12_000,
        expectedPaymentRevision: 1,
        reasonExplanation: 'Administrator cancelled the confirmed lesson',
      },
    });

    expect(result.status).toBe('success');
    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe('cancelled');
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data.refundedAmount).toBe(12_000);
  });

  it('rejects a financial cancellation when the captured Payment revision is stale', async () => {
    const original = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(original);
    const payment = original.snapshot().docs.get(`payments/${paymentId}`)!.data;
    const executor = forkExecutor(original, {
      [`payments/${paymentId}`]: { ...payment, revision: 2 },
    });
    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T12:00:00.000Z'),
      executor
    );

    const result = await commands.execute({
      kind: 'resolve_booking_cancellation',
      context: accountContext('administrator', adminAccountId, 'admin-stale-payment-01', 1),
      intent: {
        bookingId,
        decision: 'direct_cancel',
        refundAmount: 12_000,
        expectedPaymentRevision: 1,
        reasonExplanation: 'Stale financial confirmation must fail',
      },
    });

    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('stale_version');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'confirmed'
    );
  });

  it('rejects client cancellation at or after startAt', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const commands = createProductionCanonicalCommands(
      environment('2026-01-15T09:00:00.000Z'),
      executor
    );
    const result = await commands.execute(requestCancellationEnvelope('cancel-late-01'));
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('invalid_transition');
    }
  });

  it('withdraws pending cancellation back to confirmed', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const commandsAt = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    await commandsAt.execute(requestCancellationEnvelope('cancel-pending-02'));

    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T10:00:00.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'withdraw_booking_cancellation_request',
      context: accountContext('account_owner', accountId, 'withdraw-01', 2),
      intent: { bookingId },
    });
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'confirmed'
    );
    const recipients = cancellationRecipients(executor);
    expect(recipients).toHaveLength(2);
    expect(recipients).toEqual(
      expect.arrayContaining([
        {
          templateId: 'booking_pending_cancellation',
          recipient: { kind: 'account', id: accountId },
        },
        {
          templateId: 'booking_cancellation_withdrawn',
          recipient: { kind: 'account', id: accountId },
        },
      ])
    );
  });

  it('admin approves pending cancellation with partial refund', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const pendingCommands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    await pendingCommands.execute(requestCancellationEnvelope('cancel-pending-03'));

    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T12:00:00.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'resolve_booking_cancellation',
      context: accountContext('administrator', adminAccountId, 'approve-01', 2),
      intent: {
        bookingId,
        decision: 'approve',
        refundAmount: 6_000,
        expectedPaymentRevision: 1,
        reasonExplanation: 'Approved 50% refund',
      },
    });
    expect(result.status).toBe('success');
    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe('cancelled');
    expect(snapshot.docs.get(`payments/${paymentId}`)?.data.refundedAmount).toBe(6_000);
    expect(snapshot.docs.get(`users/${accountId}/wallet/state`)?.data.balance).toBe(44_000);
  });

  it('admin rejects pending cancellation before endsAt back to confirmed', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const pendingCommands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    await pendingCommands.execute(requestCancellationEnvelope('cancel-pending-04'));

    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T12:00:00.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'resolve_booking_cancellation',
      context: accountContext('administrator', adminAccountId, 'reject-01', 2),
      intent: {
        bookingId,
        decision: 'reject',
        reasonExplanation: 'Keep lesson',
      },
    });
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'confirmed'
    );
  });

  it('admin rejects a multi-participant cancellation after endsAt using the full attendance set', async () => {
    const baseExecutor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(baseExecutor, [participantId, participantTwoId]);
    const pendingCommands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      baseExecutor
    );
    await pendingCommands.execute(requestCancellationEnvelope('cancel-pending-05'));

    const attendanceId = attendanceIdFromBookingIdentity({
      strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
      subjectKind: 'booking',
      occurrenceId,
      participantId,
    });
    const secondAttendanceId = attendanceIdFromBookingIdentity({
      strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
      subjectKind: 'booking',
      occurrenceId,
      participantId: participantTwoId,
    });
    const executor = forkExecutor(baseExecutor, {
      [`attendance/${attendanceId}`]: AttendanceSchema.parse({
        attendanceId,
        subject: {
          subjectKind: 'booking',
          bookingId,
          occurrenceId,
          participantId,
        },
        attendanceStatus: 'present',
        recordedBy: { kind: 'instructor', instructorId },
        recordedAt: lessonEndsAt,
        lastChangedBy: { kind: 'instructor', instructorId },
        updatedAt: lessonEndsAt,
        revision: 1,
        correlationId,
      }) as unknown as Record<string, unknown>,
      [`attendance/${secondAttendanceId}`]: AttendanceSchema.parse({
        attendanceId: secondAttendanceId,
        subject: {
          subjectKind: 'booking',
          bookingId,
          occurrenceId,
          participantId: participantTwoId,
        },
        attendanceStatus: 'absent',
        recordedBy: { kind: 'instructor', instructorId },
        recordedAt: lessonEndsAt,
        lastChangedBy: { kind: 'instructor', instructorId },
        updatedAt: lessonEndsAt,
        revision: 1,
        correlationId,
      }) as unknown as Record<string, unknown>,
    });

    const commands = createProductionCanonicalCommands(
      environment('2026-01-15T11:00:00.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'resolve_booking_cancellation',
      context: accountContext('administrator', adminAccountId, 'reject-02', 2),
      intent: {
        bookingId,
        decision: 'reject',
        reasonExplanation: 'Participant attended',
      },
    });
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'completed'
    );
  });

  it('admin rejects after endsAt with missing attendance creates one admin issue', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const pendingCommands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    await pendingCommands.execute(requestCancellationEnvelope('cancel-pending-06'));

    const commands = createProductionCanonicalCommands(
      environment('2026-01-15T11:00:00.000Z'),
      executor
    );
    const envelope = {
      kind: 'resolve_booking_cancellation' as const,
      context: accountContext('administrator', adminAccountId, 'reject-03', 2),
      intent: {
        bookingId,
        decision: 'reject' as const,
        reasonExplanation: 'Need attendance',
      },
    };
    const first = await commands.execute(envelope);
    const second = await commands.execute(envelope);
    expect(first.status).toBe('success');
    expect(second.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'confirmed'
    );
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('admin_issues/')).length
    ).toBe(2);
  });

  it('allows a parent_guardian to cancel a single managed-child individual booking', async () => {
    const childParticipantId = ParticipantIdSchema.parse('participant_cancel_child_01');
    const childManagementId = ParticipantManagementIdSchema.parse('management_cancel_child_01');
    const executor = createInMemoryCanonicalTransactionExecutor({
      ...seedBase(),
      [`participants/${childParticipantId}`]: {
        participantId: childParticipantId,
        displayName: 'Managed Child',
        age: { kind: 'age_years', years: 12 },
        skillLevel: 'beginner',
        discipline: 'ski',
        management: { kind: 'managed', participantManagementId: childManagementId },
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_child_participant',
          lastChangedByCommandId: 'command_seed_child_participant',
          correlationId,
        },
      },
      [`participant_management/${childManagementId}`]: {
        participantManagementId: childManagementId,
        participantId: childParticipantId,
        accountId,
        role: 'owner',
        authority: 'parent_guardian',
        status: 'active',
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_child_management',
          lastChangedByCommandId: 'command_seed_child_management',
          correlationId,
        },
      },
    });
    await createConfirmedBooking(executor, [childParticipantId], 'parent_guardian');
    const startsAt = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.occurrence.interval
      .startsAt;
    const requestAt = addMillisecondsToCanonicalTimestamp(
      startsAt,
      -INDIVIDUAL_BOOKING_CLIENT_CANCELLATION_WINDOW_MS
    );
    const commands = createProductionCanonicalCommands(
      environment(isoFromTimestamp(requestAt)),
      executor
    );
    const result = await commands.execute({
      kind: 'request_booking_cancellation',
      context: accountContext('parent_guardian', accountId, 'cancel-child-01', 1),
      intent: { bookingId },
    });
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'cancelled'
    );
    expect(cancellationRecipients(executor)).toEqual([
      { templateId: 'booking_cancelled', recipient: { kind: 'account', id: accountId } },
    ]);
    const recipientIds = cancellationRecipients(executor).map((entry) => entry.recipient.id);
    expect(recipientIds).not.toContain(childParticipantId);
    expect(recipientIds).not.toContain(bookingId);
  });

  it('denies cancellation when exercisedCapability does not match party authorities', async () => {
    const childParticipantId = ParticipantIdSchema.parse('participant_cancel_child_02');
    const childManagementId = ParticipantManagementIdSchema.parse('management_cancel_child_02');
    const executor = createInMemoryCanonicalTransactionExecutor({
      ...seedBase(),
      [`participants/${childParticipantId}`]: {
        participantId: childParticipantId,
        displayName: 'Managed Child Two',
        age: { kind: 'age_years', years: 12 },
        skillLevel: 'beginner',
        discipline: 'ski',
        management: { kind: 'managed', participantManagementId: childManagementId },
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_child_participant_two',
          lastChangedByCommandId: 'command_seed_child_participant_two',
          correlationId,
        },
      },
      [`participant_management/${childManagementId}`]: {
        participantManagementId: childManagementId,
        participantId: childParticipantId,
        accountId,
        role: 'owner',
        authority: 'parent_guardian',
        status: 'active',
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_child_management_two',
          lastChangedByCommandId: 'command_seed_child_management_two',
          correlationId,
        },
      },
    });
    await createConfirmedBooking(executor, [childParticipantId], 'parent_guardian');
    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'request_booking_cancellation',
      context: accountContext('account_owner', accountId, 'cancel-child-wrong-capability', 1),
      intent: { bookingId },
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('forbidden');
    }
  });

  it('denies cancellation for an unrelated account', async () => {
    const unrelatedAccountId = AccountIdSchema.parse('account_cancel_unrelated_01');
    const executor = createInMemoryCanonicalTransactionExecutor({
      ...seedBase(),
      [`users/${unrelatedAccountId}`]: AccountSchema.parse({
        accountId: unrelatedAccountId,
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_unrelated_account',
          lastChangedByCommandId: 'command_seed_unrelated_account',
          correlationId,
        },
      }),
      [`users/${unrelatedAccountId}/wallet/state`]: WalletSchema.parse({
        accountId: unrelatedAccountId,
        currency: 'KZT',
        balance: 50_000,
        revision: 1,
        eventRevision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
      }),
    });
    await createConfirmedBooking(executor);
    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      executor
    );
    const result = await commands.execute({
      kind: 'request_booking_cancellation',
      context: accountContext('account_owner', unrelatedAccountId, 'cancel-unrelated-01', 1),
      intent: { bookingId },
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('forbidden');
    }
  });

  it('denies cancellation when the account manages only part of a multi-participant party', async () => {
    const otherAccountId = AccountIdSchema.parse('account_cancel_other_01');
    const executor = createInMemoryCanonicalTransactionExecutor({
      ...seedBase(),
      [`users/${otherAccountId}`]: AccountSchema.parse({
        accountId: otherAccountId,
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_other_account',
          lastChangedByCommandId: 'command_seed_other_account',
          correlationId,
        },
      }),
    });
    await createConfirmedBooking(executor, [participantId, participantTwoId]);
    const forkedExecutor = forkExecutor(executor, {
      [`participant_management/${managementTwoId}`]: {
        participantManagementId: managementTwoId,
        participantId: participantTwoId,
        accountId: otherAccountId,
        role: 'owner',
        authority: 'self',
        status: 'active',
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_management_two',
          lastChangedByCommandId: 'command_seed_management_two',
          correlationId,
        },
      },
    });
    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T09:00:01.000Z'),
      forkedExecutor
    );
    const result = await commands.execute(requestCancellationEnvelope('cancel-partial-party-01', 1));
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('forbidden');
    }
  });

  it('returns invalid_transition for terminal lifecycle instead of masking as forbidden', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(seedBase());
    await createConfirmedBooking(executor);
    const startsAt = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.occurrence.interval
      .startsAt;
    const requestAt = addMillisecondsToCanonicalTimestamp(
      startsAt,
      -INDIVIDUAL_BOOKING_CLIENT_CANCELLATION_WINDOW_MS
    );
    const cancelCommands = createProductionCanonicalCommands(
      environment(isoFromTimestamp(requestAt)),
      executor
    );
    expect(
      (await cancelCommands.execute(requestCancellationEnvelope('cancel-terminal-01'))).status
    ).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'cancelled'
    );

    const commands = createProductionCanonicalCommands(
      environment('2026-01-14T12:00:00.000Z'),
      executor
    );
    const result = await commands.execute(requestCancellationEnvelope('cancel-terminal-02', 2));
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('invalid_transition');
    }
  });
});
