import { describe, expect, it } from 'vitest';
import {
  AccountSchema,
  AccountIdSchema,
  BookingSchema,
  BookingIdSchema,
  InstructorIdSchema,
  OccurrenceIdSchema,
  ParticipantSchema,
  ParticipantIdSchema,
  ParticipantManagementIdSchema,
  PaymentSchema,
  ATTENDANCE_IDENTITY_STRATEGY_VERSION,
  attendanceIdFromBookingIdentity,
  createOpenAdminIssue,
  paymentIdFromBookingId,
  timestampFromDate,
} from '@ski-academy/shared-domain';
import {
  buildAdminLessonBookingReadModel,
  buildInstructorLessonBookingReadModel,
  buildLessonBookingReadModel,
  canAccountViewLessonBookingFinancial,
  canAccountViewLessonBookingService,
  queryLessonBookingReadModels,
  type LessonBookingReadAuthorizationContext,
} from './lessonBookingReadModels';

const accountId = AccountIdSchema.parse('account_read_model_01');
const otherAccountId = AccountIdSchema.parse('account_read_model_02');
const participantId = ParticipantIdSchema.parse('participant_read_model_01');
const bookingId = BookingIdSchema.parse('booking_read_model_01');
const paymentId = paymentIdFromBookingId(bookingId);
const instructorId = InstructorIdSchema.parse('instructor_read_model_01');
const decidedAt = timestampFromDate(new Date('2026-01-01T10:00:00.000Z'));

function seedBooking(payerAccountId?: typeof accountId) {
  return {
    bookingId,
    attribution: {
      bookingOrigin: 'account' as const,
      bookedBy: { kind: 'account' as const, accountId },
    },
    party: {
      kind: 'individual' as const,
      participantIds: [participantId],
    },
    occurrence: {
      occurrenceId: OccurrenceIdSchema.parse('occurrence_read_model_01'),
      instructorId,
      interval: {
        startsAt: timestampFromDate(new Date('2026-06-15T09:00:00.000Z')),
        endsAt: timestampFromDate(new Date('2026-06-15T10:00:00.000Z')),
      },
      timeZone: 'Asia/Almaty',
      scheduleRevision: 1,
      serviceParty: { participantIds: [participantId] },
    },
    lifecycle: { status: 'confirmed' as const },
    paymentId,
    ...(payerAccountId ? { payerAccountId } : {}),
    revision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
    audit: {
      createdByCommandId: 'command_seed',
      lastChangedByCommandId: 'command_seed',
      correlationId: 'correlation_read_model_01',
    },
  };
}

function authContext(): LessonBookingReadAuthorizationContext {
  const participantManagementId = ParticipantManagementIdSchema.parse('pm_read_model_01');
  return {
    account: {
      accountId,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId: 'correlation_read_model_01',
      },
    },
    participantManagement: [
      {
        participantManagementId,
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
          correlationId: 'correlation_read_model_01',
        },
      },
    ],
    participants: [
      {
        participantId,
        displayName: 'Student',
        age: { kind: 'age_years', years: 20 },
        skillLevel: 'beginner',
        discipline: 'ski',
        management: {
          kind: 'managed',
          participantManagementId,
        },
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed',
          lastChangedByCommandId: 'command_seed',
          correlationId: 'correlation_read_model_01',
        },
      },
    ],
  };
}

describe('lesson booking read authorization', () => {
  it('allows service visibility through participant management', () => {
    const booking = seedBooking(accountId);
    expect(canAccountViewLessonBookingService(authContext(), accountId, booking as never)).toBe(
      true
    );
    expect(
      canAccountViewLessonBookingService(authContext(), otherAccountId, booking as never)
    ).toBe(false);
  });

  it('exposes financial visibility only to payer account', () => {
    const booking = seedBooking(accountId);
    const payment = {
      paymentId,
      subjectType: 'booking' as const,
      subjectId: bookingId,
      currency: 'KZT' as const,
      originalPrice: 10000,
      price: 10000,
      paidAmount: 10000,
      refundedAmount: 0,
      retainedAmount: 10000,
      settledAmount: 10000,
      writtenOffAmount: 0,
      outstandingAmount: 0,
      paymentStatus: 'paid' as const,
      payerAccountId: accountId,
      incrementalRequirements: [],
      eventRevision: 1,
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId: 'correlation_read_model_01',
      },
    };

    expect(
      canAccountViewLessonBookingFinancial(accountId, booking as never, payment as never)
    ).toBe(true);
    expect(
      canAccountViewLessonBookingFinancial(otherAccountId, booking as never, payment as never)
    ).toBe(false);
  });
});

function createAdminReadFirestore(input: {
  readonly bookings: readonly { readonly id: string; readonly data: Record<string, unknown> }[];
  readonly documents: Readonly<Record<string, Readonly<Record<string, Record<string, unknown>>>>>;
  readonly reads?: Map<string, number>;
}): Firestore {
  const recordRead = (path: string) => input.reads?.set(path, (input.reads.get(path) ?? 0) + 1);
  const readNested = (record: Record<string, unknown>, path: string): unknown =>
    path
      .split('.')
      .reduce<unknown>(
        (value, part) =>
          typeof value === 'object' && value !== null
            ? (value as Record<string, unknown>)[part]
            : undefined,
        record
      );

  const matchesBooking = (value: string | readonly string[], bookingId: unknown) =>
    typeof value === 'string' ? value === bookingId : value.includes(String(bookingId));

  const bookingsQuery = (
    filters: ReadonlyArray<{ field: string; value: unknown }> = [],
    cursor?: readonly [number, number, string],
    maximum?: number
  ): Record<string, unknown> => ({
    orderBy: () => bookingsQuery(filters, cursor, maximum),
    where: (field: string, _operator: string, value: unknown) =>
      bookingsQuery([...filters, { field, value }], cursor, maximum),
    startAfter: (seconds: number, nanoseconds: number, id: string) =>
      bookingsQuery(filters, [seconds, nanoseconds, id], maximum),
    limit: (value: number) => bookingsQuery(filters, cursor, value),
    get: async () => {
      const filteredBookings = input.bookings.filter((document) =>
        filters.every(({ field, value }) => readNested(document.data, field) === value)
      );
      const ordered = [...filteredBookings].sort((left, right) => {
        const leftUpdated = readNested(left.data, 'updatedAt') as {
          seconds: number;
          nanoseconds: number;
        };
        const rightUpdated = readNested(right.data, 'updatedAt') as {
          seconds: number;
          nanoseconds: number;
        };
        return (
          rightUpdated.seconds - leftUpdated.seconds ||
          rightUpdated.nanoseconds - leftUpdated.nanoseconds ||
          String(left.data.bookingId).localeCompare(String(right.data.bookingId))
        );
      });
      const afterCursor = cursor
        ? ordered.filter((document) => {
            const updated = readNested(document.data, 'updatedAt') as {
              seconds: number;
              nanoseconds: number;
            };
            return (
              updated.seconds < cursor[0] ||
              (updated.seconds === cursor[0] && updated.nanoseconds < cursor[1]) ||
              (updated.seconds === cursor[0] &&
                updated.nanoseconds === cursor[1] &&
                String(document.data.bookingId) > cursor[2])
            );
          })
        : ordered;
      return {
        docs: afterCursor.slice(0, maximum).map((document) => ({
          id: document.id,
          data: () => document.data,
        })),
      };
    },
  });

  return {
    collection: (name: string) => {
      if (name === 'bookings') {
        return {
          ...bookingsQuery(),
          doc: (id: string) => ({
            get: async () => {
              recordRead(`bookings/${id}`);
              const document = input.bookings.find((candidate) => candidate.id === id);
              return {
                id,
                exists: document !== undefined,
                data: () => document?.data,
              };
            },
          }),
        };
      }
      if (name === 'admin_issues') {
        return {
          where: (_field: string, _operator: string, value: string | readonly string[]) => ({
            limit: () => ({
              get: async () => ({
                docs: Object.entries(input.documents.admin_issues ?? {})
                  .filter(([, data]) =>
                    matchesBooking(value, (data.subjectRef as { bookingId?: string }).bookingId)
                  )
                  .map(([id, data]) => ({
                    id,
                    data: () => data,
                    get: (field: string) => readNested(data, field),
                  })),
              }),
            }),
          }),
        };
      }
      if (name === 'booking_change_requests') {
        return {
          where: (_field: string, _operator: string, value: string | readonly string[]) => ({
            limit: () => ({
              get: async () => ({
                docs: Object.entries(input.documents.booking_change_requests ?? {})
                  .filter(([, data]) => matchesBooking(value, data.bookingId))
                  .map(([id, data]) => ({
                    id,
                    data: () => data,
                    get: (field: string) => readNested(data, field),
                  })),
              }),
            }),
          }),
        };
      }
      return {
        doc: (id: string) => ({
          get: async () => {
            recordRead(`${name}/${id}`);
            const data = input.documents[name]?.[id];
            return {
              id,
              exists: data !== undefined,
              data: () => data,
            };
          },
        }),
      };
    },
    getAll: async (...refs: Array<{ get: () => Promise<unknown> }>) =>
      Promise.all(refs.map((ref) => ref.get())),
  } as unknown as Firestore;
}

describe('Admin lesson booking read models', () => {
  const adminId = AccountIdSchema.parse('account_admin_lesson_read_01');
  const adminActor = { kind: 'administrator' as const, accountId: adminId };
  const readNow = timestampFromDate(new Date('2026-08-01T10:00:00.000Z'));

  function canonicalBooking(
    id: string,
    updatedIso: string,
    lifecycle:
      | { status: 'confirmed' }
      | {
          status: 'pending_cancellation';
          requestedAt: ReturnType<typeof timestampFromDate>;
        }
  ) {
    const parsedId = BookingIdSchema.parse(id);
    const participant = ParticipantIdSchema.parse(`participant_${id}`);
    return BookingSchema.parse({
      bookingId: parsedId,
      attribution: {
        bookingOrigin: 'account',
        bookedBy: { kind: 'account', accountId: adminId },
      },
      party: { kind: 'individual', participantIds: [participant] },
      occurrence: {
        occurrenceId: OccurrenceIdSchema.parse(`occurrence_${id}`),
        instructorId,
        interval: {
          startsAt: timestampFromDate(new Date('2026-08-02T09:00:00.000Z')),
          endsAt: timestampFromDate(new Date('2026-08-02T10:00:00.000Z')),
        },
        timeZone: 'Asia/Almaty',
        scheduleRevision: 3,
        serviceParty: {
          participantIds: [participant],
          frozenAt: readNow,
        },
      },
      lifecycle,
      paymentId: paymentIdFromBookingId(parsedId),
      payerAccountId: adminId,
      revision: 4,
      createdAt: timestampFromDate(new Date('2026-07-01T10:00:00.000Z')),
      updatedAt: timestampFromDate(new Date(updatedIso)),
      audit: {
        createdByCommandId: `command_create_${id}`,
        lastChangedByCommandId: `command_update_${id}`,
        correlationId: `correlation_${id}`,
      },
    });
  }

  function adminFixture(
    bookings: readonly ReturnType<typeof canonicalBooking>[],
    options: {
      readonly unmanagedGuest?: boolean;
      readonly incompleteGuest?: boolean;
      readonly unpaidPayment?: boolean;
      readonly partialOutstandingPayment?: { readonly price: number; readonly paid: number };
      readonly omitPaymentPayerAccountId?: boolean;
      readonly guestContact?: { readonly phone: string; readonly email?: string };
    } = {}
  ) {
    const participantDocuments: Record<string, Record<string, unknown>> = {};
    const paymentDocuments: Record<string, Record<string, unknown>> = {};
    for (const booking of bookings) {
      for (const participantIdValue of booking.party.participantIds) {
        if (participantDocuments[participantIdValue]) {
          continue;
        }
        participantDocuments[participantIdValue] = ParticipantSchema.parse({
          participantId: participantIdValue,
          displayName: `Student ${participantIdValue}`,
          age: options.incompleteGuest ? { kind: 'unknown' } : { kind: 'age_years', years: 17 },
          ...(options.incompleteGuest ? {} : { skillLevel: 'intermediate' }),
          discipline: 'ski',
          management: options.unmanagedGuest
            ? { kind: 'unmanaged_guest' }
            : {
                kind: 'managed',
                participantManagementId: `management_${participantIdValue}`,
              },
          lifecycle: { status: 'active' },
          revision: 1,
          createdAt: booking.createdAt,
          updatedAt: booking.updatedAt,
          audit: {
            createdByCommandId: `command_participant_${participantIdValue}`,
            lastChangedByCommandId: `command_participant_${participantIdValue}`,
            correlationId: `correlation_participant_${participantIdValue}`,
          },
        }) as unknown as Record<string, unknown>;
      }
      const partial = options.partialOutstandingPayment;
      const paymentPrice = partial?.price ?? 50_000;
      const paymentPaid = partial ? partial.paid : options.unpaidPayment ? 0 : 50_000;
      const paymentOutstanding = partial
        ? partial.price - partial.paid
        : options.unpaidPayment
          ? 50_000
          : 0;
      paymentDocuments[booking.paymentId] = PaymentSchema.parse({
        paymentId: booking.paymentId,
        subjectType: 'booking',
        subjectId: booking.bookingId,
        currency: 'KZT',
        originalPrice: paymentPrice,
        price: paymentPrice,
        paidAmount: paymentPaid,
        refundedAmount: 0,
        retainedAmount: paymentPaid,
        settledAmount: paymentPaid,
        writtenOffAmount: 0,
        outstandingAmount: paymentOutstanding,
        paymentStatus:
          paymentOutstanding > 0 ? (paymentPaid > 0 ? 'partially_paid' : 'unpaid') : 'paid',
        ...(options.omitPaymentPayerAccountId ? {} : { payerAccountId: adminId }),
        incrementalRequirements: [],
        eventRevision: 1,
        revision: 2,
        createdAt: booking.createdAt,
        updatedAt: booking.updatedAt,
      }) as unknown as Record<string, unknown>;
    }
    const issueBooking = bookings[0]!;
    const issue = createOpenAdminIssue({
      identity: {
        strategyVersion: 'issue:v1',
        kind: 'unresolved_pending_cancellation',
        subjectKind: 'booking',
        subjectId: issueBooking.bookingId,
        occurrenceId: issueBooking.occurrence.occurrenceId,
      },
      now: issueBooking.updatedAt,
      correlationId: `correlation_issue_${issueBooking.bookingId}`,
      commandId: `command_issue_${issueBooking.bookingId}`,
    });
    const account = AccountSchema.parse({
      accountId: adminId,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: issueBooking.createdAt,
      updatedAt: issueBooking.updatedAt,
      audit: {
        createdByCommandId: 'command_admin_account',
        lastChangedByCommandId: 'command_admin_account',
        correlationId: 'correlation_admin_account',
      },
    });
    const reads = new Map<string, number>();
    return {
      issue,
      reads,
      firestore: createAdminReadFirestore({
        bookings: bookings.map((booking) => ({
          id: booking.bookingId,
          data: booking as unknown as Record<string, unknown>,
        })),
        documents: {
          instructors: {
            [instructorId]: {
              id: instructorId,
              name: 'Canonical Coach',
              pricePerHourKZT: 50_000,
            },
          },
          participants: participantDocuments,
          guest_contacts: Object.fromEntries(
            bookings
              .filter(
                (booking) => booking.attribution.bookingOrigin === 'guest' && options.guestContact
              )
              .map((booking) => [
                `booking_${booking.bookingId}`,
                {
                  subject: { kind: 'booking', bookingId: booking.bookingId },
                  ...options.guestContact,
                  dataScope: 'live',
                  createdAt: booking.createdAt,
                },
              ])
          ),
          payments: paymentDocuments,
          users: {
            [adminId]: {
              ...(account as unknown as Record<string, unknown>),
              role: 'admin',
              displayName: 'Admin Payer',
            },
          },
          admin_issues: {
            [issue.issueId]: issue as unknown as Record<string, unknown>,
          },
        },
        reads,
      }),
    };
  }

  it.each([
    ['confirmed', true, '2026-08-02T10:00:00.000Z', true],
    ['pending_cancellation', true, '2026-08-02T10:00:00.000Z', true],
    ['confirmed', false, '2026-08-02T10:00:00.000Z', false],
    ['confirmed', true, '2026-08-02T08:00:00.000Z', false],
    ['completed', true, '2026-08-02T10:00:00.000Z', false],
    ['no_show', true, '2026-08-02T10:00:00.000Z', false],
  ] as const)(
    'projects precise bulk authorization: %s frozen=%s at %s',
    async (status, frozen, now, expected) => {
      const base = canonicalBooking('booking_admin_bulk_auth', '2026-08-01T12:00:00.000Z', {
        status: 'confirmed',
      });
      const booking = BookingSchema.parse({
        ...base,
        updatedAt: base.occurrence.interval.endsAt,
        lifecycle:
          status === 'completed'
            ? { status, completedAt: base.occurrence.interval.endsAt }
            : status === 'no_show'
              ? { status, noShowAt: base.occurrence.interval.endsAt }
              : status === 'pending_cancellation'
                ? { status, requestedAt: base.updatedAt }
                : { status },
        occurrence: {
          ...base.occurrence,
          serviceParty: {
            participantIds: base.occurrence.serviceParty.participantIds,
            ...(frozen ? { frozenAt: base.createdAt } : {}),
          },
        },
      });
      const { firestore } = adminFixture([booking]);
      const result = await queryLessonBookingReadModels(
        firestore,
        { scope: 'admin_detail', bookingId: booking.bookingId },
        { administratorActor: adminActor, now: new Date(now) }
      );
      expect(result.items[0]?.admin?.authorizedActions.canFinalizeAttendance).toBe(expected);
    }
  );

  it('deduplicates same-request Instructor, actor, and payer reads across 20 rows', async () => {
    const bookings = Array.from({ length: 20 }, (_, index) =>
      canonicalBooking(
        `booking_admin_memo_${String(index + 1).padStart(2, '0')}`,
        `2026-08-01T${String(20 - index).padStart(2, '0')}:00:00.000Z`,
        { status: 'confirmed' }
      )
    );
    const { firestore, reads } = adminFixture(bookings);

    const result = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_hot', pageSize: 20 },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );

    expect(result.items).toHaveLength(20);
    expect(reads.get(`instructors/${instructorId}`)).toBe(1);
    expect(reads.get(`users/${adminId}`)).toBe(1);
    expect(
      [...reads.entries()]
        .filter(([path]) => path.startsWith('participants/'))
        .reduce((total, [, count]) => total + count, 0)
    ).toBe(20);
    expect(
      [...reads.entries()]
        .filter(([path]) => path.startsWith('payments/'))
        .reduce((total, [, count]) => total + count, 0)
    ).toBe(20);
  });

  it.each([true, false])(
    'projects incomplete/completed guest profiles without extra reads (%s)',
    async (incompleteGuest) => {
      const base = canonicalBooking('booking_admin_guest_profile', '2026-08-01T12:00:00.000Z', {
        status: 'confirmed',
      });
      const booking = BookingSchema.parse({
        ...base,
        attribution: {
          bookingOrigin: 'guest',
          bookedBy: { kind: 'guest', guestSubjectId: 'guest_admin_profile' },
        },
      });
      const { firestore, reads } = adminFixture([booking], {
        unmanagedGuest: true,
        incompleteGuest,
      });
      const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
        now: readNow,
      });
      expect(model?.admin?.participants[0]?.age).toEqual(
        incompleteGuest ? { kind: 'unknown' } : { kind: 'age_years', years: 17 }
      );
      expect(model?.admin?.participants[0]?.skillLevel).toBe(
        incompleteGuest ? undefined : 'intermediate'
      );
      expect(reads.get(`participants/${booking.party.participantIds[0]}`)).toBe(1);
    }
  );

  it.each(['ski', 'snowboard', undefined] as const)(
    'projects persisted lesson discipline %s consistently for all roles after reload',
    async (discipline) => {
      const base = canonicalBooking('booking_discipline_reload', '2026-08-01T12:00:00.000Z', {
        status: 'confirmed',
      });
      // Reconstruct persisted data; neither profile discipline nor level is lesson authority.
      const booking = BookingSchema.parse(JSON.parse(JSON.stringify({ ...base, discipline })));
      const { firestore } = adminFixture([booking]);
      const admin = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
        now: readNow,
      });
      const instructor = await buildInstructorLessonBookingReadModel(
        firestore,
        instructorId,
        booking
      );
      const student = await buildLessonBookingReadModel(firestore, adminId, booking, {
        now: readNow,
        authContext: { participantManagement: [], participants: [] },
      });
      expect(admin).toBeDefined();
      expect(instructor).toBeDefined();
      expect(student).toBeDefined();
      expect(admin?.discipline).toBe(discipline);
      expect(instructor?.discipline).toBe(discipline);
      expect(student?.discipline).toBe(discipline);
      expect(admin?.admin?.participants[0]?.discipline).toBe('ski');
    }
  );

  it('projects canonical payment, participant, policy, issue, and action detail', async () => {
    const booking = canonicalBooking('booking_admin_detail_read_01', '2026-08-01T12:00:00.000Z', {
      status: 'pending_cancellation',
      requestedAt: timestampFromDate(new Date('2026-08-01T10:00:00.000Z')),
    });
    const { firestore, issue } = adminFixture([booking]);
    const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
      now: readNow,
    });

    expect(model?.admin).toMatchObject({
      participants: [
        {
          participantId: booking.party.participantIds[0],
          skillLevel: 'intermediate',
          discipline: 'ski',
          age: { kind: 'age_years', years: 17 },
        },
      ],
      attribution: {
        bookingOrigin: 'account',
        bookedBy: { kind: 'account', accountId: adminId },
      },
      payer: { accountId: adminId, displayName: 'Admin Payer' },
      payment: {
        paymentId: booking.paymentId,
        status: 'paid',
        revision: 2,
        currency: 'KZT',
        originalPrice: 50_000,
        price: 50_000,
        paid: 50_000,
        refunded: 0,
        retained: 50_000,
        settled: 50_000,
        writtenOff: 0,
        outstanding: 0,
      },
      cancellationFinancial: {
        timing: 'pending_request',
        maximumRefund: 50_000,
        suggestedRefund: 50_000,
      },
      relatedIssues: [{ issueId: issue.issueId }],
      relatedOpenChangeRequests: [],
      scheduleRevision: 3,
      serviceParticipantIds: booking.occurrence.serviceParty.participantIds,
      authorizedActions: {
        canConfirmGuest: false,
        canRecordGuestPayment: false,
        canDirectCancel: false,
        canReschedule: false,
        canChangeInstructor: false,
        canChangeDuration: false,
        canRecordAttendance: false,
        canResolveCancellation: true,
        canResolveAttendanceOutcome: false,
        canLinkGuestToAccount: false,
      },
    });
    expect(model?.admin?.payment).not.toHaveProperty('totalPrice');
    expect(model?.admin?.payment).not.toHaveProperty('paidAmount');
  });

  it('authorizes canonical guest confirmation without treating a managed party as linkable', async () => {
    const base = canonicalBooking('booking_admin_guest_confirm_01', '2026-08-01T12:00:00.000Z', {
      status: 'confirmed',
    });
    const booking = BookingSchema.parse({
      ...base,
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_admin_confirm_01' },
      },
      lifecycle: {
        status: 'pending',
        reservationExpiresAt: timestampFromDate(new Date('2026-08-01T13:00:00.000Z')),
      },
    });
    const { firestore } = adminFixture([booking]);

    const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
      now: readNow,
    });

    expect(model?.admin?.authorizedActions).toMatchObject({
      canConfirmGuest: false,
      canDirectCancel: false,
      canLinkGuestToAccount: false,
    });
  });

  it('authorizes cash capture only for an eligible pending underfunded guest Booking', async () => {
    const base = canonicalBooking('booking_admin_guest_payment_01', '2026-08-01T12:00:00.000Z', {
      status: 'confirmed',
    });
    const booking = BookingSchema.parse({
      ...base,
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_admin_payment_01' },
      },
      lifecycle: {
        status: 'pending',
        reservationExpiresAt: timestampFromDate(new Date('2026-08-01T13:00:00.000Z')),
      },
    });
    const { firestore } = adminFixture([booking], { unpaidPayment: true });

    const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
      now: readNow,
    });

    expect(model?.admin?.authorizedActions).toMatchObject({
      canConfirmGuest: false,
      canRecordGuestPayment: true,
    });
    expect(model?.admin?.payment).toMatchObject({
      currency: 'KZT',
      price: 50_000,
      paid: 0,
      outstanding: 50_000,
    });
  });

  it('authorizes cash capture for a confirmed guest Booking with repriced outstanding remainder', async () => {
    const base = canonicalBooking(
      'booking_admin_guest_payment_confirmed_01',
      '2026-08-01T12:00:00.000Z',
      { status: 'confirmed' }
    );
    const booking = BookingSchema.parse({
      ...base,
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_admin_payment_confirmed' },
      },
      lifecycle: { status: 'confirmed' },
      payerAccountId: undefined,
    });
    const { firestore } = adminFixture([booking], {
      partialOutstandingPayment: { price: 60_000, paid: 50_000 },
      omitPaymentPayerAccountId: true,
    });

    const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
      now: readNow,
    });

    expect(model?.admin?.authorizedActions).toMatchObject({
      canRecordGuestPayment: true,
      canPayFromWallet: false,
    });
    expect(model?.admin?.payment).toMatchObject({
      status: 'partially_paid',
      price: 60_000,
      paid: 50_000,
      outstanding: 10_000,
    });
  });

  it('does not authorize cash capture when a confirmed guest Booking is fully paid', async () => {
    const base = canonicalBooking(
      'booking_admin_guest_payment_confirmed_paid_01',
      '2026-08-01T12:00:00.000Z',
      { status: 'confirmed' }
    );
    const booking = BookingSchema.parse({
      ...base,
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_admin_payment_confirmed_paid' },
      },
      lifecycle: { status: 'confirmed' },
    });
    const { firestore } = adminFixture([booking]);

    const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
      now: readNow,
    });

    expect(model?.admin?.authorizedActions.canRecordGuestPayment).toBe(false);
    expect(model?.admin?.payment).toMatchObject({
      status: 'paid',
      outstanding: 0,
    });
  });

  it('projects admin canReschedule from administrator reschedule eligibility', async () => {
    const confirmed = canonicalBooking(
      'booking_admin_reschedule_confirmed',
      '2026-08-01T12:00:00.000Z',
      {
        status: 'confirmed',
      }
    );
    const { firestore: confirmedFirestore } = adminFixture([confirmed]);
    const confirmedModel = await buildAdminLessonBookingReadModel(
      confirmedFirestore,
      adminActor,
      confirmed,
      { now: readNow }
    );
    expect(confirmedModel?.admin?.authorizedActions.canReschedule).toBe(true);

    const activePendingBase = canonicalBooking(
      'booking_admin_reschedule_pending_active',
      '2026-08-01T12:00:00.000Z',
      { status: 'confirmed' }
    );
    const activePending = BookingSchema.parse({
      ...activePendingBase,
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_admin_reschedule_active' },
      },
      lifecycle: {
        status: 'pending',
        reservationExpiresAt: timestampFromDate(new Date('2026-08-01T13:00:00.000Z')),
      },
    });
    const { firestore: activePendingFirestore } = adminFixture([activePending], {
      unpaidPayment: true,
    });
    const activePendingModel = await buildAdminLessonBookingReadModel(
      activePendingFirestore,
      adminActor,
      activePending,
      { now: readNow }
    );
    expect(activePendingModel?.admin?.authorizedActions.canReschedule).toBe(true);
    expect(activePendingModel?.admin?.authorizedActions.canChangeInstructor).toBe(false);

    const expiredBookingId = BookingIdSchema.parse('booking_admin_reschedule_pending_expired');
    const expiredPending = BookingSchema.parse({
      ...activePending,
      bookingId: expiredBookingId,
      paymentId: paymentIdFromBookingId(expiredBookingId),
      lifecycle: {
        status: 'pending',
        reservationExpiresAt: timestampFromDate(new Date('2026-08-01T09:00:00.000Z')),
      },
    });
    const { firestore: expiredFirestore } = adminFixture([expiredPending], { unpaidPayment: true });
    const expiredModel = await buildAdminLessonBookingReadModel(
      expiredFirestore,
      adminActor,
      expiredPending,
      { now: readNow }
    );
    expect(expiredModel?.admin?.authorizedActions.canReschedule).toBe(false);

    const cancelled = BookingSchema.parse({
      ...canonicalBooking('booking_admin_reschedule_cancelled', '2026-08-01T12:00:00.000Z', {
        status: 'confirmed',
      }),
      lifecycle: {
        status: 'cancelled',
        cancelledAt: readNow,
        reasonCode: 'administrator_cancelled',
      },
    });
    const { firestore: cancelledFirestore } = adminFixture([cancelled]);
    const cancelledModel = await buildAdminLessonBookingReadModel(
      cancelledFirestore,
      adminActor,
      cancelled,
      { now: readNow }
    );
    expect(cancelledModel?.admin?.authorizedActions.canReschedule).toBe(false);
  });

  it('authorizes Admin guest identity linking for a unique unmanaged guest Participant', async () => {
    const base = canonicalBooking('booking_admin_guest_link_01', '2026-08-01T12:00:00.000Z', {
      status: 'confirmed',
    });
    const booking = BookingSchema.parse({
      ...base,
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_admin_link_01' },
      },
      lifecycle: {
        status: 'pending',
        reservationExpiresAt: timestampFromDate(new Date('2026-08-01T13:00:00.000Z')),
      },
      occurrence: {
        ...base.occurrence,
        serviceParty: { participantIds: base.party.participantIds },
      },
    });
    const { firestore } = adminFixture([booking], {
      unmanagedGuest: true,
      guestContact: { phone: '+7 701 123 45 67', email: 'guest@example.com' },
    });

    const model = await buildAdminLessonBookingReadModel(firestore, adminActor, booking, {
      now: readNow,
    });

    expect(model?.admin?.authorizedActions).toMatchObject({
      canConfirmGuest: false,
      canLinkGuestToAccount: true,
    });
    expect(model?.admin?.guestIdentityLinkUnavailableReason).toBeUndefined();
    expect(model?.admin?.guestContact).toEqual({
      phone: '+7 701 123 45 67',
      email: 'guest@example.com',
    });
    const instructor = await buildInstructorLessonBookingReadModel(
      firestore,
      instructorId,
      booking
    );
    expect(instructor).toBeDefined();
    expect(instructor?.admin).toBeUndefined();
    expect(JSON.stringify(instructor)).not.toContain('guest@example.com');
    expect(JSON.stringify(instructor)).not.toContain('+7 701 123 45 67');
    expect(JSON.stringify(model?.participants)).not.toContain('guest@example.com');
  });

  it('lists only pending guest-origin bookings in admin_pending_guest (not paid confirmed guest-origin)', async () => {
    const pendingGuest = BookingSchema.parse({
      ...canonicalBooking('booking_admin_pending_guest_01', '2026-08-01T14:00:00.000Z', {
        status: 'confirmed',
      }),
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_pending_guest_01' },
      },
      lifecycle: {
        status: 'pending',
        reservationExpiresAt: timestampFromDate(new Date('2026-08-01T15:00:00.000Z')),
      },
    });
    const confirmedPaidGuest = BookingSchema.parse({
      ...canonicalBooking('booking_admin_confirmed_guest_01', '2026-08-01T13:30:00.000Z', {
        status: 'confirmed',
      }),
      attribution: {
        bookingOrigin: 'guest',
        bookedBy: { kind: 'guest', guestSubjectId: 'guest_subject_confirmed_guest_01' },
      },
      lifecycle: { status: 'confirmed' },
    });
    const accountConfirmed = canonicalBooking(
      'booking_admin_account_confirmed_01',
      '2026-08-01T13:00:00.000Z',
      { status: 'confirmed' }
    );
    const { firestore } = adminFixture([pendingGuest, confirmedPaidGuest, accountConfirmed]);

    const pending = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_pending_guest', pageSize: 20 },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(pending.scope).toBe('admin_pending_guest');
    expect(pending.items.map((item) => item.bookingId)).toEqual([pendingGuest.bookingId]);
    expect(pending.items[0]).toMatchObject({
      bookingOrigin: 'guest',
      lifecycle: { status: 'pending' },
    });

    const hot = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_hot', pageSize: 20 },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(hot.items.map((item) => item.bookingId)).toEqual(
      expect.arrayContaining([
        pendingGuest.bookingId,
        confirmedPaidGuest.bookingId,
        accountConfirmed.bookingId,
      ])
    );
  });

  it('returns Admin hot/detail/history with stable bounded cursors and canonical-only rows', async () => {
    const hot = canonicalBooking('booking_admin_page_hot_01', '2026-08-01T13:00:00.000Z', {
      status: 'confirmed',
    });
    const history = BookingSchema.parse({
      ...canonicalBooking('booking_admin_page_history_01', '2026-08-01T11:00:00.000Z', {
        status: 'confirmed',
      }),
      lifecycle: {
        status: 'cancelled',
        cancelledAt: timestampFromDate(new Date('2026-08-01T11:00:00.000Z')),
        reasonCode: 'administrator_cancelled',
      },
    });
    const legacy = {
      bookingId: 'booking_admin_legacy_course_01',
      courseId: 'course_legacy_01',
      updatedAt: timestampFromDate(new Date('2026-08-01T12:00:00.000Z')),
    };
    const firestore = createAdminReadFirestore({
      bookings: [
        { id: hot.bookingId, data: hot as unknown as Record<string, unknown> },
        { id: legacy.bookingId, data: legacy },
        { id: history.bookingId, data: history as unknown as Record<string, unknown> },
      ],
      documents: {
        instructors: {
          [instructorId]: {
            id: instructorId,
            name: 'Canonical Coach',
            pricePerHourKZT: 50_000,
          },
        },
        participants: Object.fromEntries(
          [hot, history].map((booking) => {
            const participantIdValue = booking.party.participantIds[0]!;
            return [
              participantIdValue,
              ParticipantSchema.parse({
                participantId: participantIdValue,
                displayName: 'Student',
                age: { kind: 'age_years', years: 18 },
                skillLevel: 'beginner',
                discipline: 'ski',
                management: { kind: 'unmanaged_guest' },
                lifecycle: { status: 'active' },
                revision: 1,
                createdAt: booking.createdAt,
                updatedAt: booking.updatedAt,
                audit: {
                  createdByCommandId: `command_${booking.bookingId}`,
                  lastChangedByCommandId: `command_${booking.bookingId}`,
                  correlationId: `correlation_${booking.bookingId}`,
                },
              }) as unknown as Record<string, unknown>,
            ];
          })
        ),
        payments: Object.fromEntries(
          [hot, history].map((booking) => [
            booking.paymentId,
            PaymentSchema.parse({
              paymentId: booking.paymentId,
              subjectType: 'booking',
              subjectId: booking.bookingId,
              currency: 'KZT',
              originalPrice: 1,
              price: 1,
              paidAmount: 1,
              refundedAmount: 0,
              retainedAmount: 1,
              settledAmount: 1,
              writtenOffAmount: 0,
              outstandingAmount: 0,
              paymentStatus: 'paid',
              payerAccountId: adminId,
              incrementalRequirements: [],
              eventRevision: 1,
              revision: 1,
              createdAt: booking.createdAt,
              updatedAt: booking.updatedAt,
            }) as unknown as Record<string, unknown>,
          ])
        ),
        users: {
          [adminId]: {
            accountId: adminId,
            lifecycle: { status: 'active' },
            revision: 1,
            createdAt: hot.createdAt,
            updatedAt: hot.updatedAt,
            audit: {
              createdByCommandId: 'command_admin',
              lastChangedByCommandId: 'command_admin',
              correlationId: 'correlation_admin',
            },
            displayName: 'Admin',
          },
        },
        admin_issues: {},
      },
    });

    const first = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_hot', pageSize: 1 },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(first.items.map((item) => item.bookingId)).toEqual([hot.bookingId]);
    expect(first.hasMore).toBe(true);
    const skippedLegacy = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_hot', pageSize: 1, cursor: first.nextCursor },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(skippedLegacy.items).toEqual([]);
    expect(skippedLegacy.hasMore).toBe(true);
    const finalHotPage = await queryLessonBookingReadModels(
      firestore,
      {
        scope: 'admin_hot',
        pageSize: 1,
        cursor: skippedLegacy.nextCursor,
      },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(finalHotPage.items).toEqual([]);
    expect(finalHotPage.hasMore).toBe(false);

    const historyResult = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_history' },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(historyResult.items.map((item) => item.bookingId)).toEqual([history.bookingId]);
    const instructorHot = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_hot', pageSize: 1 },
      { instructorId, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    const instructorHistory = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_history', pageSize: 1 },
      { instructorId, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(instructorHot.items.map((item) => item.bookingId)).toEqual([hot.bookingId]);
    expect(instructorHot.items[0]?.guestPaymentSummary).toBeUndefined();
    expect(instructorHistory.items.map((item) => item.bookingId)).toEqual([history.bookingId]);
    const detail = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_detail', bookingId: hot.bookingId },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(detail.items[0]?.bookingId).toBe(hot.bookingId);
    expect(detail.items[0]?.admin).toBeDefined();
    expect(detail.items[0]?.admin?.authorizedActions.canDirectCancel).toBe(true);
  });

  it('returns pre-F3 and F3 single/multi-participant lesson Bookings in Admin hot', async () => {
    const legacy = canonicalBooking('booking_admin_f3_legacy_01', '2026-08-01T16:00:00.000Z', {
      status: 'confirmed',
    });
    const singleBase = canonicalBooking('booking_admin_f3_single_01', '2026-08-01T15:00:00.000Z', {
      status: 'confirmed',
    });
    const single = BookingSchema.parse({
      ...singleBase,
      pricingSnapshot: {
        strategyVersion: 'lesson_party:v1',
        baseLessonPriceKzt: 12_000,
        additionalParticipantSurchargePerHourKzt: 5_000,
        settingsRevision: 1,
        lessonDurationMinutes: 60,
        participantCount: 1,
        totalPriceKzt: 12_000,
      },
    });
    const extraParticipant = ParticipantIdSchema.parse('participant_booking_admin_f3_multi_extra');
    const multiBase = canonicalBooking('booking_admin_f3_multi_01', '2026-08-01T14:00:00.000Z', {
      status: 'confirmed',
    });
    const multiParticipantIds = [...multiBase.party.participantIds, extraParticipant];
    const multi = BookingSchema.parse({
      ...multiBase,
      party: { kind: 'family_group', participantIds: multiParticipantIds },
      occurrence: {
        ...multiBase.occurrence,
        serviceParty: {
          ...multiBase.occurrence.serviceParty,
          participantIds: multiParticipantIds,
        },
      },
      pricingSnapshot: {
        strategyVersion: 'lesson_party:v1',
        baseLessonPriceKzt: 12_000,
        additionalParticipantSurchargePerHourKzt: 5_000,
        settingsRevision: 1,
        lessonDurationMinutes: 60,
        participantCount: 2,
        totalPriceKzt: 17_000,
      },
    });
    const { firestore } = adminFixture([legacy, single, multi]);
    const result = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_hot', pageSize: 20 },
      { administratorActor: adminActor, now: new Date('2026-08-01T10:00:00.000Z') }
    );
    expect(result.items.map((item) => item.bookingId).sort()).toEqual(
      [legacy.bookingId, single.bookingId, multi.bookingId].sort()
    );
    expect(result.items.find((item) => item.bookingId === multi.bookingId)?.participantIds).toEqual(
      multiParticipantIds
    );
  });
});

describe('Instructor lesson booking attendance projection', () => {
  it('projects per-participant attendance and remaining family_group actions after completed', async () => {
    const now = timestampFromDate(new Date('2026-08-02T11:00:00.000Z'));
    const participantA = ParticipantIdSchema.parse('participant_instructor_att_a');
    const participantB = ParticipantIdSchema.parse('participant_instructor_att_b');
    const participantC = ParticipantIdSchema.parse('participant_instructor_att_c');
    const groupBookingId = BookingIdSchema.parse('booking_instructor_att_group_01');
    const occurrenceId = OccurrenceIdSchema.parse('occurrence_instructor_att_group_01');
    const startsAt = timestampFromDate(new Date('2026-08-02T09:00:00.000Z'));
    const endsAt = timestampFromDate(new Date('2026-08-02T10:00:00.000Z'));
    const booking = BookingSchema.parse({
      bookingId: groupBookingId,
      attribution: {
        bookingOrigin: 'account',
        bookedBy: { kind: 'account', accountId },
      },
      party: {
        kind: 'family_group',
        participantIds: [participantA, participantB, participantC],
      },
      occurrence: {
        occurrenceId,
        instructorId,
        interval: { startsAt, endsAt },
        timeZone: 'Asia/Almaty',
        scheduleRevision: 1,
        serviceParty: {
          participantIds: [participantA, participantB, participantC],
          frozenAt: startsAt,
        },
      },
      lifecycle: { status: 'completed', completedAt: endsAt },
      paymentId: paymentIdFromBookingId(groupBookingId),
      revision: 2,
      createdAt: decidedAt,
      updatedAt: endsAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId: 'correlation_instructor_att',
      },
    });
    const attendanceAId = attendanceIdFromBookingIdentity({
      strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
      subjectKind: 'booking',
      occurrenceId,
      participantId: participantA,
    });
    const participantDoc = (participant: typeof participantA, name: string) =>
      ParticipantSchema.parse({
        participantId: participant,
        displayName: name,
        ...(participant === participantA ? { avatarUrl: 'https://example.com/alice.jpg' } : {}),
        age: { kind: 'age_years', years: 18 },
        skillLevel: 'beginner',
        discipline: 'ski',
        management: { kind: 'unmanaged_guest' },
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed',
          lastChangedByCommandId: 'command_seed',
          correlationId: 'correlation_instructor_att',
        },
      });

    const firestore = createAdminReadFirestore({
      bookings: [{ id: booking.bookingId, data: booking as unknown as Record<string, unknown> }],
      documents: {
        instructors: {
          [instructorId]: {
            id: instructorId,
            name: 'Canonical Coach',
            pricePerHourKZT: 50_000,
          },
        },
        participants: {
          [participantA]: participantDoc(participantA, 'Alice') as unknown as Record<
            string,
            unknown
          >,
          [participantB]: participantDoc(participantB, 'Bob') as unknown as Record<string, unknown>,
          [participantC]: participantDoc(participantC, 'Cara') as unknown as Record<
            string,
            unknown
          >,
        },
        attendance: {
          [attendanceAId]: {
            attendanceId: attendanceAId,
            subject: {
              subjectKind: 'booking',
              bookingId: groupBookingId,
              occurrenceId,
              participantId: participantA,
            },
            attendanceStatus: 'present',
            recordedBy: { kind: 'instructor', instructorId },
            recordedAt: endsAt,
            lastChangedBy: { kind: 'instructor', instructorId },
            updatedAt: endsAt,
            revision: 1,
            correlationId: 'correlation_instructor_att',
          },
        },
        payments: {},
        admin_issues: {},
      },
    });

    const result = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_history' },
      { instructorId, now: new Date('2026-08-02T11:00:00.000Z') }
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.participants).toContainEqual(
      expect.objectContaining({
        participantId: participantA,
        displayName: 'Alice',
        avatarUrl: 'https://example.com/alice.jpg',
      })
    );
    expect(result.items[0]?.attendance).toEqual([
      {
        participantId: participantA,
        attendanceStatus: 'present',
        revision: 1,
        authorizedActions: { canRecordPresent: false, canRecordAbsent: false },
      },
      {
        participantId: participantB,
        authorizedActions: { canRecordPresent: true, canRecordAbsent: true },
      },
      {
        participantId: participantC,
        authorizedActions: { canRecordPresent: true, canRecordAbsent: true },
      },
    ]);
    expect(result.items[0]?.admin).toBeUndefined();
    expect(now.seconds).toBeGreaterThan(0);
  });

  it('keeps ended confirmed bookings in instructor_hot until the attendance window closes', async () => {
    const endsAt = timestampFromDate(new Date('2026-08-02T10:00:00.000Z'));
    const startsAt = timestampFromDate(new Date('2026-08-02T09:00:00.000Z'));
    const booking = BookingSchema.parse({
      bookingId: BookingIdSchema.parse('booking_instructor_ended_confirmed_01'),
      attribution: {
        bookingOrigin: 'account',
        bookedBy: { kind: 'account', accountId },
      },
      party: { kind: 'individual', participantIds: [participantId] },
      occurrence: {
        occurrenceId: OccurrenceIdSchema.parse('occurrence_instructor_ended_confirmed_01'),
        instructorId,
        interval: { startsAt, endsAt },
        timeZone: 'Asia/Almaty',
        scheduleRevision: 1,
        serviceParty: { participantIds: [participantId], frozenAt: startsAt },
      },
      lifecycle: { status: 'confirmed' },
      paymentId: paymentIdFromBookingId(
        BookingIdSchema.parse('booking_instructor_ended_confirmed_01')
      ),
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: 'command_seed',
        correlationId: 'correlation_instructor_ended_confirmed',
      },
    });
    const firestore = createAdminReadFirestore({
      bookings: [{ id: booking.bookingId, data: booking as unknown as Record<string, unknown> }],
      documents: {
        instructors: {
          [instructorId]: {
            id: instructorId,
            name: 'Canonical Coach',
            pricePerHourKZT: 50_000,
          },
        },
        participants: {
          [participantId]: ParticipantSchema.parse({
            participantId,
            displayName: 'Student',
            age: { kind: 'age_years', years: 18 },
            skillLevel: 'beginner',
            discipline: 'ski',
            management: { kind: 'unmanaged_guest' },
            lifecycle: { status: 'active' },
            revision: 1,
            createdAt: decidedAt,
            updatedAt: decidedAt,
            audit: {
              createdByCommandId: 'command_seed',
              lastChangedByCommandId: 'command_seed',
              correlationId: 'correlation_instructor_ended_confirmed',
            },
          }) as unknown as Record<string, unknown>,
        },
        payments: {},
        admin_issues: {},
      },
    });

    const operational = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_hot' },
      { instructorId, now: new Date('2026-08-02T11:00:00.000Z') }
    );
    expect(operational.items.map((item) => item.bookingId)).toEqual([booking.bookingId]);
    const historyDuringWindow = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_history' },
      { instructorId, now: new Date('2026-08-02T11:00:00.000Z') }
    );
    expect(historyDuringWindow.items).toEqual([]);

    const afterWindowHot = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_hot' },
      { instructorId, now: new Date('2026-08-03T10:00:00.001Z') }
    );
    expect(afterWindowHot.items).toEqual([]);
    const afterWindowHistory = await queryLessonBookingReadModels(
      firestore,
      { scope: 'instructor_history' },
      { instructorId, now: new Date('2026-08-03T10:00:00.001Z') }
    );
    expect(afterWindowHistory.items.map((item) => item.bookingId)).toEqual([booking.bookingId]);
  });
});
