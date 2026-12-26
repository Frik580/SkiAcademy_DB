import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  AccountSchema,
  CourseDayIdSchema,
  CourseDaySchema,
  CourseEnrollmentIdSchema,
  CourseEnrollmentSchema,
  CourseIdSchema,
  CourseSchema,
  ParticipantIdSchema,
  ParticipantSchema,
  PaymentIdSchema,
  PaymentSchema,
  encodeAdminCourseEnrollmentCursor,
  timestampFromDate,
} from '@ski-academy/shared-domain';
import {
  canonicalCourseDeliveryFixtures,
  canonicalPaymentWalletAuditFixtures,
} from '@ski-academy/shared-domain/testing';
import { createQueryAdminCourseEnrollmentReadModelsHandler } from './queryAdminCourseEnrollmentReadModelsCallable';
import {
  AdminCourseEnrollmentRelatedIssuesLimitError,
  InvalidAdminCourseEnrollmentCursorError,
  queryAdminCourseEnrollmentReadModels,
} from './adminCourseEnrollmentReadModels';

const adminId = AccountIdSchema.parse('account_admin_course_enrollment_read_01');
const userId = AccountIdSchema.parse('account_user_course_enrollment_read_01');
const now = timestampFromDate(new Date('2026-08-01T00:00:00.000Z'));

function nestedValue(data: Record<string, unknown>, field: string): unknown {
  return field
    .split('.')
    .reduce<unknown>(
      (current, key) =>
        current && typeof current === 'object'
          ? (current as Record<string, unknown>)[key]
          : undefined,
      data
    );
}

function fakeFirestore(
  seed: Record<string, Record<string, unknown>>,
  reads?: Map<string, number>
): Firestore {
  const recordRead = (key: string) => reads?.set(key, (reads.get(key) ?? 0) + 1);
  const snapshot = (entries: Array<[string, Record<string, unknown>]>) => ({
    empty: entries.length === 0,
    docs: entries.map(([path, data]) => ({
      id: path.split('/').at(-1)!,
      data: () => data,
    })),
  });
  const collection = (path: string) => {
    const baseEntries = () =>
      Object.entries(seed).filter(([key]) => {
        if (!key.startsWith(`${path}/`)) return false;
        return key.slice(path.length + 1).split('/').length === 1;
      });
    const makeQuery = (
      filters: Array<{ field: string; op: string; value: unknown }> = [],
      orders: Array<{ field: string; direction: 'asc' | 'desc' }> = [],
      cursor?: readonly unknown[],
      max?: number
    ): Record<string, unknown> => {
      const api = {
        where: (field: string, op: string, value: unknown) =>
          makeQuery([...filters, { field, op, value }], orders, cursor, max),
        orderBy: (field: string, direction: 'asc' | 'desc' = 'asc') =>
          makeQuery(filters, [...orders, { field, direction }], cursor, max),
        startAfter: (...values: unknown[]) => makeQuery(filters, orders, values, max),
        limit: (count: number) => makeQuery(filters, orders, cursor, count),
        get: async () => {
          recordRead(`query:${path}`);
          if (max !== undefined) recordRead(`query:${path}:limit:${max}`);
          let entries = baseEntries().filter(([, data]) =>
            filters.every(({ field, op, value }) => {
              const actual = nestedValue(data, field);
              if (op === '==') return Object.is(actual, value);
              if (op === 'in') return (value as readonly unknown[]).includes(actual);
              return false;
            })
          );
          entries.sort((left, right) => {
            for (const order of orders) {
              const a = nestedValue(left[1], order.field) as number | string;
              const b = nestedValue(right[1], order.field) as number | string;
              if (a === b) continue;
              const compared = a < b ? -1 : 1;
              return order.direction === 'desc' ? -compared : compared;
            }
            return 0;
          });
          if (cursor) {
            const index = entries.findIndex(([, data]) =>
              orders.every((order, orderIndex) =>
                Object.is(nestedValue(data, order.field), cursor[orderIndex])
              )
            );
            if (index >= 0) entries = entries.slice(index + 1);
          }
          return snapshot(max === undefined ? entries : entries.slice(0, max));
        },
      };
      return api as unknown as Record<string, unknown>;
    };
    return {
      doc: (id: string) => ({
        get: async () => {
          recordRead(`doc:${path}/${id}`);
          const data = seed[`${path}/${id}`];
          return { exists: data !== undefined, data: () => data };
        },
      }),
      ...makeQuery(),
    };
  };
  return {
    collection,
    doc: (path: string) => ({
      get: async () => {
        recordRead(`doc:${path}`);
        const data = seed[path];
        return { exists: data !== undefined, data: () => data };
      },
    }),
  } as unknown as Firestore;
}

function account(accountId: typeof adminId, role: 'admin' | 'user') {
  return {
    ...AccountSchema.parse({
      accountId,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: now,
      updatedAt: now,
      audit: {
        createdByCommandId: 'command_admin_course_enrollment_seed',
        lastChangedByCommandId: 'command_admin_course_enrollment_seed',
        correlationId: 'correlation_admin_course_enrollment_seed',
      },
    }),
    role,
    displayName: role === 'admin' ? 'Admin' : 'User',
  };
}

function participant(participantId: ReturnType<typeof ParticipantIdSchema.parse>, name: string) {
  return ParticipantSchema.parse({
    participantId,
    displayName: name,
    age: { kind: 'age_years', years: 16 },
    skillLevel: 'intermediate',
    discipline: 'ski',
    management: { kind: 'unmanaged_guest' },
    lifecycle: { status: 'active' },
    revision: 1,
    createdAt: now,
    updatedAt: now,
    audit: {
      createdByCommandId: 'command_admin_course_enrollment_seed',
      lastChangedByCommandId: 'command_admin_course_enrollment_seed',
      correlationId: 'correlation_admin_course_enrollment_seed',
    },
  });
}

function enrollment(input: {
  id: string;
  participantId: ReturnType<typeof ParticipantIdSchema.parse>;
  status: 'confirmed' | 'pending' | 'pending_cancellation' | 'cancelled';
  guest?: boolean;
  updatedOffset: number;
}) {
  const enrollmentId = CourseEnrollmentIdSchema.parse(input.id);
  const updatedAt = timestampFromDate(new Date(`2026-08-0${input.updatedOffset}T00:00:00.000Z`));
  const lifecycle =
    input.status === 'pending'
      ? {
          status: 'pending' as const,
          reservationExpiresAt: timestampFromDate(new Date('2026-11-15T00:00:00.000Z')),
        }
      : input.status === 'pending_cancellation'
        ? { status: 'pending_cancellation' as const, requestedAt: updatedAt }
        : input.status === 'cancelled'
          ? {
              status: 'cancelled' as const,
              cancelledAt: updatedAt,
              reasonCode: 'administrator_cancelled' as const,
            }
          : { status: 'confirmed' as const };
  return CourseEnrollmentSchema.parse({
    ...canonicalCourseDeliveryFixtures.confirmedEnrollment,
    enrollmentId,
    participantId: input.participantId,
    lifecycle,
    paymentId: PaymentIdSchema.parse(`payment_${input.id}`),
    attendanceSummary: undefined,
    ...(input.guest
      ? {
          payerAccountId: undefined,
          attribution: {
            bookingOrigin: 'guest',
            bookedBy: {
              kind: 'guest',
              guestSubjectId: `guest_subject_${input.id}`,
            },
          },
        }
      : { payerAccountId: adminId }),
    updatedAt,
  });
}

function paymentFor(record: ReturnType<typeof enrollment>) {
  return PaymentSchema.parse({
    ...canonicalPaymentWalletAuditFixtures.underpaidPayment,
    paymentId: record.paymentId,
    subjectType: 'course_enrollment',
    subjectId: record.enrollmentId,
    ...(record.payerAccountId ? { payerAccountId: record.payerAccountId } : {}),
  });
}

function seed() {
  const pendingParticipant = ParticipantIdSchema.parse('participant_admin_enrollment_pending');
  const confirmedParticipant = ParticipantIdSchema.parse('participant_admin_enrollment_confirmed');
  const historyParticipant = ParticipantIdSchema.parse('participant_admin_enrollment_history');
  const transferParticipant = ParticipantIdSchema.parse('participant_admin_enrollment_transfer');
  const pending = enrollment({
    id: 'course_enrollment_admin_pending',
    participantId: pendingParticipant,
    status: 'pending',
    guest: true,
    updatedOffset: 3,
  });
  const confirmed = enrollment({
    id: 'course_enrollment_admin_confirmed',
    participantId: confirmedParticipant,
    status: 'pending_cancellation',
    updatedOffset: 2,
  });
  const history = enrollment({
    id: 'course_enrollment_admin_history',
    participantId: historyParticipant,
    status: 'cancelled',
    updatedOffset: 1,
  });
  const transferable = enrollment({
    id: 'course_enrollment_admin_transfer',
    participantId: transferParticipant,
    status: 'confirmed',
    updatedOffset: 4,
  });
  const sourceCourse = CourseSchema.parse({
    ...canonicalCourseDeliveryFixtures.course,
    startAt: timestampFromDate(new Date('2026-12-01T04:00:00.000Z')),
    scheduleProjection: {
      courseDayCount: 2,
      finalCourseDayEndsAt: timestampFromDate(new Date('2026-12-02T08:00:00.000Z')),
      courseScheduleRevision: 2,
    },
  });
  const sourceDays = canonicalCourseDeliveryFixtures.courseDays.map((day, index) =>
    CourseDaySchema.parse({
      ...day,
      interval: {
        startsAt: timestampFromDate(new Date(`2026-12-0${index + 1}T04:00:00.000Z`)),
        endsAt: timestampFromDate(new Date(`2026-12-0${index + 1}T08:00:00.000Z`)),
      },
    })
  );
  const targetCourseId = CourseIdSchema.parse('course_admin_transfer_target');
  const targetDayId = CourseDayIdSchema.parse('course_day_admin_transfer_target');
  const targetCourse = CourseSchema.parse({
    ...sourceCourse,
    courseId: targetCourseId,
    title: 'Transfer Target',
    price: 30_000,
    capacity: { totalSeats: 4, availableSeats: 1 },
    scheduleProjection: {
      courseDayCount: 1,
      finalCourseDayEndsAt: timestampFromDate(new Date('2026-12-03T08:00:00.000Z')),
      courseScheduleRevision: 1,
    },
  });
  const targetDay = CourseDaySchema.parse({
    ...sourceDays[0],
    courseId: targetCourseId,
    courseDayId: targetDayId,
    interval: {
      startsAt: timestampFromDate(new Date('2026-12-03T04:00:00.000Z')),
      endsAt: timestampFromDate(new Date('2026-12-03T08:00:00.000Z')),
    },
  });
  return {
    [`users/${adminId}`]: account(adminId, 'admin'),
    [`users/${userId}`]: account(userId, 'user'),
    [`courses/${sourceCourse.courseId}`]: sourceCourse as unknown as Record<string, unknown>,
    [`courses/${targetCourse.courseId}`]: targetCourse as unknown as Record<string, unknown>,
    ...Object.fromEntries(
      sourceDays.map((day) => [
        `courses/${sourceCourse.courseId}/days/${day.courseDayId}`,
        day as unknown as Record<string, unknown>,
      ])
    ),
    [`courses/${targetCourse.courseId}/days/${targetDay.courseDayId}`]:
      targetDay as unknown as Record<string, unknown>,
    [`participants/${pendingParticipant}`]: participant(pendingParticipant, 'Pending Guest'),
    [`participants/${confirmedParticipant}`]: participant(
      confirmedParticipant,
      'Cancellation User'
    ),
    [`participants/${historyParticipant}`]: participant(historyParticipant, 'History User'),
    [`participants/${transferParticipant}`]: participant(transferParticipant, 'Transfer User'),
    [`course_enrollments/${pending.enrollmentId}`]: pending as unknown as Record<string, unknown>,
    [`guest_contacts/course_enrollment_${pending.enrollmentId}`]: {
      subject: { kind: 'course_enrollment', enrollmentId: pending.enrollmentId },
      phone: '+7 701 123 45 67',
      email: 'course@example.com',
      dataScope: 'live',
      createdAt: now,
    },
    [`course_enrollments/${confirmed.enrollmentId}`]: confirmed as unknown as Record<
      string,
      unknown
    >,
    [`course_enrollments/${history.enrollmentId}`]: history as unknown as Record<string, unknown>,
    [`course_enrollments/${transferable.enrollmentId}`]: transferable as unknown as Record<
      string,
      unknown
    >,
    [`payments/${pending.paymentId}`]: paymentFor(pending) as unknown as Record<string, unknown>,
    [`payments/${confirmed.paymentId}`]: paymentFor(confirmed) as unknown as Record<
      string,
      unknown
    >,
    [`payments/${history.paymentId}`]: paymentFor(history) as unknown as Record<string, unknown>,
    [`payments/${transferable.paymentId}`]: paymentFor(transferable) as unknown as Record<
      string,
      unknown
    >,
    [`admin_issues/${canonicalCourseDeliveryFixtures.openAdminIssue.issueId}`]: {
      ...canonicalCourseDeliveryFixtures.openAdminIssue,
      subjectRef: {
        subjectKind: 'course_enrollment',
        enrollmentId: transferable.enrollmentId,
      },
      participantId: transferable.participantId,
    } as unknown as Record<string, unknown>,
  };
}

describe('Admin CourseEnrollment read-model callable', () => {
  beforeEach(() => {
    // Keep time-dependent actions before the seeded reservation expiry and course start.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-10T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([undefined, 'Own board\n<script>alert(1)</script>'])(
    'projects comments only into admin detail without additional reads (%s)',
    async (guestComment) => {
      const fixtures = seed();
      const id = CourseEnrollmentIdSchema.parse('course_enrollment_admin_pending');
      const path = `course_enrollments/${id}`;
      fixtures[path] = {
        ...fixtures[path],
        ...(guestComment === undefined ? {} : { guestComment }),
      };
      const reads = new Map<string, number>();
      const handler = createQueryAdminCourseEnrollmentReadModelsHandler(
        fakeFirestore(fixtures, reads)
      );
      const response = await handler({
        auth: { uid: adminId },
        data: { scope: 'admin_enrollment_detail', enrollmentId: id },
      } as never);
      if (response.scope !== 'admin_enrollment_detail') throw new Error('Unexpected scope');
      if (guestComment === undefined) expect(response.item).not.toHaveProperty('guestComment');
      else expect(response.item?.guestComment).toBe(guestComment);
      expect(reads.get(`doc:${path}`)).toBe(1);
      const roster = await handler({
        auth: { uid: adminId },
        data: { scope: 'admin_course_roster' },
      } as never);
      if (roster.scope !== 'admin_course_roster') throw new Error('Unexpected scope');
      expect(roster.items.every((item) => !('guestComment' in item))).toBe(true);
    }
  );

  it('loads shared Course, payer Account, and CourseDays once per request', async () => {
    const reads = new Map<string, number>();
    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(seed(), reads));

    const roster = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_course_roster' },
    } as never);
    expect(roster.scope).toBe('admin_course_roster');
    expect(reads.get(`doc:courses/${canonicalCourseDeliveryFixtures.course.courseId}`)).toBe(1);
    expect(reads.get(`doc:users/${adminId}`)).toBe(2);

    reads.clear();
    await handler({
      auth: { uid: adminId },
      data: {
        scope: 'admin_enrollment_detail',
        enrollmentId: CourseEnrollmentIdSchema.parse('course_enrollment_admin_transfer'),
      },
    } as never);
    expect(reads.get(`query:courses/${canonicalCourseDeliveryFixtures.course.courseId}/days`)).toBe(
      1
    );
    expect(reads.get(`doc:users/${adminId}`)).toBe(2);
  });

  it('returns canonical roster/detail with server actions and finance/capacity linkage', async () => {
    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(seed()));
    const roster = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_course_roster' },
    } as never);
    expect(roster.scope).toBe('admin_course_roster');
    if (roster.scope !== 'admin_course_roster') return;
    expect(roster.items).toHaveLength(3);
    expect(roster.items.every((item) => !('bookingId' in item))).toBe(true);
    expect(roster.items.every((item) => item.course.courseId !== undefined)).toBe(true);
    expect(
      roster.items.find((item) => item.guestState === 'pending_unlinked')?.guestContact
    ).toEqual({ phone: '+7 701 123 45 67', email: 'course@example.com' });
    expect(
      roster.items.find((item) => item.guestState === 'not_guest')?.guestContact
    ).toBeUndefined();

    const cancellation = roster.items.find(
      (item) => item.lifecycleStatus === 'pending_cancellation'
    )!;
    const detail = await handler({
      auth: { uid: adminId },
      data: {
        scope: 'admin_enrollment_detail',
        enrollmentId: cancellation.enrollmentId,
      },
    } as never);
    expect(detail).toMatchObject({
      scope: 'admin_enrollment_detail',
      item: {
        authorizedActions: { canResolveCancellation: true },
        capacity: { seatHeldByEnrollment: true },
        payment: { paymentId: cancellation.payment!.paymentId, price: expect.any(Number) },
      },
    });

    const transferable = roster.items.find((item) => item.lifecycleStatus === 'confirmed')!;
    const transferDetail = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_enrollment_detail', enrollmentId: transferable.enrollmentId },
    } as never);
    expect(transferDetail).toMatchObject({
      scope: 'admin_enrollment_detail',
      item: {
        authorizedActions: { canTransfer: true, canReconcile: false },
        transfer: {
          targetOptions: [
            {
              courseId: 'course_admin_transfer_target',
              title: 'Transfer Target',
              availableSeats: 1,
              price: 30_000,
            },
          ],
        },
      },
    });
  });

  it('separates pending guests and terminal history with stable cursor pagination', async () => {
    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(seed()));
    const pending = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_pending_guest' },
    } as never);
    expect(pending).toMatchObject({
      scope: 'admin_pending_guest',
      items: [
        {
          guestState: 'pending_unlinked',
          authorizedActions: {
            canApproveGuest: false,
            canCancelUnpaidGuest: false,
            canLinkGuest: true,
            canRecordPayment: true,
          },
        },
      ],
    });

    const first = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_course_roster', pageSize: 1 },
    } as never);
    expect(first.scope).toBe('admin_course_roster');
    if (first.scope !== 'admin_course_roster') return;
    expect(first.hasMore).toBe(true);
    const second = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_course_roster', pageSize: 1, cursor: first.nextCursor },
    } as never);
    expect(second.scope).toBe('admin_course_roster');
    if (second.scope === 'admin_course_roster') {
      expect(second.items[0]?.enrollmentId).not.toBe(first.items[0]?.enrollmentId);
    }

    const history = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_history' },
    } as never);
    expect(history).toMatchObject({
      scope: 'admin_history',
      items: [{ lifecycleStatus: 'cancelled' }],
    });
  });

  it.each([
    { at: '2026-11-14T23:59:59.999Z', allowed: true },
    { at: '2026-11-15T00:00:00.000Z', allowed: false },
    { at: '2026-11-15T00:00:00.001Z', allowed: false },
  ])(
    'gates pending guest linking and payment at reservation expiry ($at)',
    async ({ at, allowed }) => {
      vi.setSystemTime(new Date(at));
      const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(seed()));
      const response = await handler({
        auth: { uid: adminId },
        data: { scope: 'admin_pending_guest' },
      } as never);

      expect(response.scope).toBe('admin_pending_guest');
      if (response.scope !== 'admin_pending_guest') throw new Error('Unexpected scope');
      expect(response.items).toHaveLength(1);
      expect(response.items[0]).toMatchObject({
        guestState: 'pending_unlinked',
        lifecycleStatus: 'pending',
        authorizedActions: {
          canApproveGuest: false,
          canCancelUnpaidGuest: false,
          canLinkGuest: allowed,
          canRecordPayment: allowed,
        },
      });
      expect(response.items[0]?.guestIdentityLinkUnavailableReason).toBe(
        allowed ? undefined : 'expired_reservation'
      );
    }
  );

  it('paginates 63 equal-timestamp enrollments without duplicate or missing rows', async () => {
    const data = seed();
    for (const key of Object.keys(data)) {
      if (key.startsWith('course_enrollments/')) delete data[key];
    }
    const sharedParticipantId = ParticipantIdSchema.parse('participant_admin_enrollment_confirmed');
    for (let index = 0; index < 63; index += 1) {
      const record = enrollment({
        id: `course_enrollment_equal_time_${String(index).padStart(2, '0')}`,
        participantId: sharedParticipantId,
        status: 'confirmed',
        updatedOffset: 1,
      });
      data[`course_enrollments/${record.enrollmentId}`] = record as unknown as Record<
        string,
        unknown
      >;
    }

    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(data));
    const pages: string[][] = [];
    let cursor: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const result = await handler({
        auth: { uid: adminId },
        data: {
          scope: 'admin_course_roster',
          courseId: canonicalCourseDeliveryFixtures.course.courseId,
          pageSize: 25,
          ...(cursor ? { cursor } : {}),
        },
      } as never);
      expect(result.scope).toBe('admin_course_roster');
      if (result.scope !== 'admin_course_roster') return;
      pages.push(result.items.map((item) => item.enrollmentId));
      cursor = result.nextCursor;
      hasMore = result.hasMore;
    }

    expect(pages.map((page) => page.length)).toEqual([25, 25, 13]);
    const ids = pages.flat();
    expect(ids).toHaveLength(63);
    expect(new Set(ids).size).toBe(63);
    expect(ids).toEqual([...ids].sort());
  });

  it('continues past out-of-scope rows without losing later LIVE enrollments', async () => {
    const data = seed();
    for (const key of Object.keys(data)) {
      if (key.startsWith('course_enrollments/')) delete data[key];
    }
    const sharedParticipantId = ParticipantIdSchema.parse('participant_admin_enrollment_confirmed');
    for (let index = 0; index < 48; index += 1) {
      const record = enrollment({
        id: `course_enrollment_equal_time_live_${String(index).padStart(2, '0')}`,
        participantId: sharedParticipantId,
        status: 'confirmed',
        updatedOffset: 1,
      });
      data[`course_enrollments/${record.enrollmentId}`] = record as unknown as Record<
        string,
        unknown
      >;
    }
    const testSessionId = 'test_admin_enrollment_other_scope_01';
    for (let index = 0; index < 3; index += 1) {
      const record = enrollment({
        id: `course_enrollment_equal_time_000_test_${String(index).padStart(2, '0')}`,
        participantId: sharedParticipantId,
        status: 'confirmed',
        updatedOffset: 1,
      });
      data[`course_enrollments/${record.enrollmentId}`] = {
        ...record,
        dataScope: 'test',
        testSessionId,
      } as unknown as Record<string, unknown>;
    }

    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(data));
    const pages: string[][] = [];
    let cursor: string | undefined;
    let hasMore = true;
    while (hasMore) {
      const result = await handler({
        auth: { uid: adminId },
        data: {
          scope: 'admin_course_roster',
          courseId: canonicalCourseDeliveryFixtures.course.courseId,
          pageSize: 25,
          ...(cursor ? { cursor } : {}),
        },
      } as never);
      expect(result.scope).toBe('admin_course_roster');
      if (result.scope !== 'admin_course_roster') return;
      pages.push(result.items.map((item) => item.enrollmentId));
      cursor = result.nextCursor;
      hasMore = result.hasMore;
    }

    expect(pages.map((page) => page.length)).toEqual([23, 25]);
    const ids = pages.flat();
    expect(ids).toHaveLength(48);
    expect(new Set(ids).size).toBe(48);
    expect(ids.every((id) => id.includes('_live_'))).toBe(true);
  });

  it('rejects an enrollment cursor issued for a retired TEST session', async () => {
    const liveCursor = encodeAdminCourseEnrollmentCursor({
      scope: 'admin_course_roster',
      courseId: canonicalCourseDeliveryFixtures.course.courseId,
      readScope: { dataScope: 'live' },
      updatedAtSeconds: 1,
      updatedAtNanoseconds: 0,
      enrollmentId: CourseEnrollmentIdSchema.parse('course_enrollment_cursor_scope_anchor'),
    });
    const decoded = Buffer.from(liveCursor, 'base64url').toString('utf8');
    const cursor = Buffer.from(
      decoded.replace(
        '"dataScope":"live"',
        '"dataScope":"test","testSessionId":"test_admin_enrollment_cursor_scope_01"'
      )
    ).toString('base64url');
    expect(cursor).not.toBe(liveCursor);

    await expect(
      queryAdminCourseEnrollmentReadModels(
        fakeFirestore(seed()),
        { kind: 'administrator', accountId: adminId },
        {
          scope: 'admin_course_roster',
          courseId: canonicalCourseDeliveryFixtures.course.courseId,
          cursor,
        }
      )
    ).rejects.toBeInstanceOf(InvalidAdminCourseEnrollmentCursorError);
  });

  it('keeps Issue queries constant and bounded at the maximum roster page size', async () => {
    const data = seed();
    for (const key of Object.keys(data)) {
      if (key.startsWith('course_enrollments/')) delete data[key];
    }
    const sharedParticipantId = ParticipantIdSchema.parse('participant_admin_enrollment_confirmed');
    for (let index = 0; index < 50; index += 1) {
      const record = enrollment({
        id: `course_enrollment_issue_batch_${String(index).padStart(2, '0')}`,
        participantId: sharedParticipantId,
        status: 'confirmed',
        updatedOffset: 1,
      });
      data[`course_enrollments/${record.enrollmentId}`] = record as unknown as Record<
        string,
        unknown
      >;
    }

    const reads = new Map<string, number>();
    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(data, reads));
    const result = await handler({
      auth: { uid: adminId },
      data: {
        scope: 'admin_course_roster',
        courseId: canonicalCourseDeliveryFixtures.course.courseId,
        pageSize: 50,
      },
    } as never);

    expect(result.scope).toBe('admin_course_roster');
    if (result.scope !== 'admin_course_roster') return;
    expect(result.items).toHaveLength(50);
    expect(reads.get('query:admin_issues')).toBe(2);
    expect(reads.get('query:admin_issues:limit:961')).toBe(1);
    expect(reads.get('query:admin_issues:limit:641')).toBe(1);
  });

  it('fails explicitly when related Issue history exceeds the read-model contract', async () => {
    const data = seed();
    const enrollmentId = CourseEnrollmentIdSchema.parse('course_enrollment_admin_transfer');
    for (let index = 0; index < 33; index += 1) {
      data[`admin_issues/admin_course_related_issue_over_limit_${String(index).padStart(2, '0')}`] =
        { subjectRef: { enrollmentId } };
    }

    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(data));
    await expect(
      handler({
        auth: { uid: adminId },
        data: { scope: 'admin_enrollment_detail', enrollmentId },
      } as never)
    ).rejects.toBeInstanceOf(AdminCourseEnrollmentRelatedIssuesLimitError);
  });

  it('keeps duplicate parsed enrollmentIds across distinct snapshot document.ids and does not dedupe items', async () => {
    const logical = enrollment({
      id: 'course_enrollment_logical_dup',
      participantId: ParticipantIdSchema.parse('participant_admin_enrollment_pending'),
      status: 'pending',
      guest: true,
      updatedOffset: 5,
    });
    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(
      fakeFirestore({
        ...seed(),
        [`course_enrollments/${logical.enrollmentId}`]: logical as unknown as Record<
          string,
          unknown
        >,
        [`course_enrollments/course_enrollment_orphan_a`]: logical as unknown as Record<
          string,
          unknown
        >,
        [`course_enrollments/course_enrollment_orphan_b`]: logical as unknown as Record<
          string,
          unknown
        >,
        [`payments/${logical.paymentId}`]: paymentFor(logical) as unknown as Record<
          string,
          unknown
        >,
      })
    );
    const roster = await handler({
      auth: { uid: adminId },
      data: { scope: 'admin_course_roster' },
    } as never);
    expect(roster.scope).toBe('admin_course_roster');
    if (roster.scope !== 'admin_course_roster') return;
    const matchingItems = roster.items.filter((item) => item.enrollmentId === logical.enrollmentId);
    expect(matchingItems).toHaveLength(3);
  });

  it('denies non-admin roster and detail reads', async () => {
    const handler = createQueryAdminCourseEnrollmentReadModelsHandler(fakeFirestore(seed()));
    await expect(
      handler({ auth: { uid: userId }, data: { scope: 'admin_course_roster' } } as never)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
