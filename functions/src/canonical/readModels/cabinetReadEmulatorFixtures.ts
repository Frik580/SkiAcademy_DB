import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  ATTENDANCE_IDENTITY_STRATEGY_VERSION,
  attendanceIdFromBookingIdentity,
  BookingChangeRequestIdSchema,
  BookingIdSchema,
  CourseDayIdSchema,
  CourseIdSchema,
  createOpenAdminIssue,
  InstructorIdSchema,
  instructorRelationshipExpiresAt,
  instructorRelationshipIdFromPair,
  OccurrenceIdSchema,
  participantBlockIdFromDirection,
  ParticipantIdSchema,
  ParticipantManagementIdSchema,
  paymentIdFromBookingId,
  timestampFromDate,
  type ParticipantId,
} from '@ski-academy/shared-domain';

/**
 * One instructor with lessons, change requests, progress and Courses. The number
 * of records is a parameter: the tests compare the Firestore requests of a small
 * and a large cabinet.
 */
export const cabinetInstructorId = InstructorIdSchema.parse('instructor_cabinet_read_01');
export const cabinetInstructorAccountId = AccountIdSchema.parse('account_cabinet_instructor');
export const cabinetAdminAccountId = AccountIdSchema.parse('account_cabinet_admin');
export const cabinetNow = new Date('2026-06-01T00:00:00.000Z');

const createdAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const audit = {
  createdByCommandId: 'command_cabinet_read',
  lastChangedByCommandId: 'command_cabinet_read',
  correlationId: 'correlation_cabinet_read',
};
const metadata = { revision: 1, createdAt, updatedAt: createdAt, audit };
const pad = (index: number) => String(index).padStart(3, '0');
const hour = 3_600_000;

export const cabinetBookingId = (index: number) =>
  BookingIdSchema.parse(`booking_cabinet_${pad(index)}`);
export const cabinetParticipantId = (index: number, part = 'a'): ParticipantId =>
  ParticipantIdSchema.parse(`participant_cabinet_${pad(index)}_${part}`);
export const cabinetCourseId = (index: number) =>
  CourseIdSchema.parse(`course_cabinet_${pad(index)}`);
export const cabinetPayerId = (index: number) =>
  AccountIdSchema.parse(`account_cabinet_payer_${pad(index)}`);
const managementId = (participantId: ParticipantId) =>
  ParticipantManagementIdSchema.parse(`management_${participantId}`);

type Writes = Map<string, Record<string, unknown>>;

function account(accountId: string, extra: Record<string, unknown> = {}) {
  return { accountId, lifecycle: { status: 'active' }, role: 'user', ...metadata, ...extra };
}

function addParticipant(
  writes: Writes,
  participantId: ParticipantId,
  index: number,
  guest: boolean
) {
  writes.set(`participants/${participantId}`, {
    participantId,
    displayName: `Student ${participantId}`,
    age: { kind: 'age_years', years: 12 },
    skillLevel: 'beginner',
    discipline: index % 2 ? 'ski' : 'snowboard',
    management: guest
      ? { kind: 'unmanaged_guest' }
      : { kind: 'managed', participantManagementId: managementId(participantId) },
    lifecycle: { status: 'active' },
    ...metadata,
  });
  if (!guest) {
    writes.set(`participant_management/${managementId(participantId)}`, {
      participantManagementId: managementId(participantId),
      accountId: cabinetPayerId(index),
      participantId,
      role: 'owner',
      authority: 'parent_guardian',
      status: 'active',
      ...metadata,
    });
  }
  writes.set(`participant_progress/${participantId}`, {
    participantId,
    level: (index % 4) + 1,
    skillScores: { carving: index % 50 },
    skillComments: { carving: `Note ${index}` },
    ...metadata,
  });
}

/**
 * Every third lesson has two Participants, every fifth is a guest one, every
 * fourth keeps the payer only on the Payment.
 */
function addLesson(writes: Writes, index: number, upcoming: boolean) {
  const bookingId = cabinetBookingId(index);
  const guest = index % 5 === 4;
  const pair = !guest && index % 3 === 0;
  const participantIds = pair
    ? [cabinetParticipantId(index), cabinetParticipantId(index, 'b')]
    : [cabinetParticipantId(index)];
  participantIds.forEach((participantId) => addParticipant(writes, participantId, index, guest));
  writes.set(
    `users/${cabinetPayerId(index)}`,
    account(cabinetPayerId(index), { displayName: `Payer ${index}` })
  );

  const start =
    Date.parse(upcoming ? '2026-07-01T09:00:00.000Z' : '2026-02-01T09:00:00.000Z') +
    Math.floor(index / 2) * 24 * hour;
  const updatedAt = upcoming ? createdAt : timestampFromDate(new Date(start + hour));
  const startsAt = timestampFromDate(new Date(start));
  const endsAt = timestampFromDate(new Date(start + hour));
  const occurrenceId = OccurrenceIdSchema.parse(`occurrence_cabinet_${pad(index)}`);
  const paymentId = paymentIdFromBookingId(bookingId);
  writes.set(`bookings/${bookingId}`, {
    bookingId,
    attribution: guest
      ? {
          bookingOrigin: 'guest',
          bookedBy: { kind: 'guest', guestSubjectId: `guest_cabinet_${pad(index)}` },
        }
      : {
          bookingOrigin: 'account',
          bookedBy: { kind: 'account', accountId: cabinetPayerId(index) },
        },
    party: { kind: pair ? 'family_group' : 'individual', participantIds },
    occurrence: {
      occurrenceId,
      instructorId: cabinetInstructorId,
      interval: { startsAt, endsAt },
      timeZone: 'Asia/Almaty',
      scheduleRevision: 1,
      serviceParty: { participantIds, ...(upcoming ? {} : { frozenAt: startsAt }) },
    },
    lifecycle: !upcoming
      ? { status: 'completed', completedAt: endsAt }
      : guest
        ? { status: 'pending', reservationExpiresAt: startsAt }
        : { status: 'confirmed' },
    paymentId,
    ...(guest || index % 4 === 0 ? {} : { payerAccountId: cabinetPayerId(index) }),
    revision: 1,
    createdAt,
    updatedAt,
    audit,
  });
  const outstandingAmount = index % 4 === 1 ? 4_000 : 0;
  writes.set(`payments/${paymentId}`, {
    paymentId,
    subjectType: 'booking',
    subjectId: bookingId,
    currency: 'KZT',
    originalPrice: 10_000,
    price: 10_000,
    paidAmount: 10_000 - outstandingAmount,
    refundedAmount: 0,
    retainedAmount: 10_000 - outstandingAmount,
    settledAmount: 10_000 - outstandingAmount,
    writtenOffAmount: 0,
    outstandingAmount,
    paymentStatus: outstandingAmount ? 'partially_paid' : 'paid',
    ...(guest ? {} : { payerAccountId: cabinetPayerId(index) }),
    incrementalRequirements: [],
    eventRevision: 1,
    revision: 1,
    createdAt,
    updatedAt: createdAt,
  });
  if (guest) {
    writes.set(`guest_contacts/booking_${bookingId}`, {
      subject: { kind: 'booking', bookingId },
      phone: `+7700000${pad(index)}0`,
      dataScope: 'live',
      createdAt,
    });
  }
  participantIds.slice(0, upcoming ? 0 : index % 2 ? 2 : 1).forEach((participantId) => {
    const attendanceId = attendanceIdFromBookingIdentity({
      strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
      subjectKind: 'booking',
      occurrenceId,
      participantId,
    });
    writes.set(`attendance/${attendanceId}`, {
      attendanceId,
      subject: { subjectKind: 'booking', bookingId, occurrenceId, participantId },
      attendanceStatus: 'present',
      recordedBy: { kind: 'instructor', instructorId: cabinetInstructorId },
      recordedAt: endsAt,
      lastChangedBy: { kind: 'instructor', instructorId: cabinetInstructorId },
      updatedAt: endsAt,
      revision: 1,
      correlationId: audit.correlationId,
    });
  });
  if (index % 2 === 0) addChangeRequest(writes, index, 'open', { status: 'open' });
  if (index % 4 === 0) addChangeRequest(writes, index, 'second', { status: 'open' });
  addChangeRequest(writes, index, 'closed', {
    status: 'cancelled',
    cancelledAt: createdAt,
  });
  addChangeRequest(
    writes,
    index,
    'test',
    { status: 'open' },
    { dataScope: 'test', testSessionId: 'test_session_cabinet_01' }
  );
  if (index % 3 === 1) {
    const issue = createOpenAdminIssue({
      identity: {
        strategyVersion: 'issue:v1',
        kind: 'unresolved_pending_cancellation',
        subjectKind: 'booking',
        subjectId: bookingId,
        occurrenceId,
      },
      now: updatedAt,
      correlationId: audit.correlationId,
      commandId: audit.createdByCommandId,
    });
    writes.set(`admin_issues/${issue.issueId}`, { ...issue });
  }
}

export function addChangeRequest(
  writes: Writes,
  index: number,
  suffix: string,
  lifecycle: Record<string, unknown>,
  scope: Record<string, unknown> = {}
) {
  const requestId = BookingChangeRequestIdSchema.parse(
    `booking_change_request_cabinet_${pad(index)}_${suffix}`
  );
  writes.set(`booking_change_requests/${requestId}`, {
    requestId,
    bookingId: cabinetBookingId(index),
    requestType: 'instructor_unavailable',
    reason: `Reason ${index} ${suffix}`,
    lifecycle,
    ...metadata,
    ...scope,
  });
}

/** Odd Courses reach the instructor through the roster, even ones only through a CourseDay. */
function addCourse(writes: Writes, index: number, archived: boolean, title: string) {
  const courseId = cabinetCourseId(index);
  const roster = index % 2 === 1;
  const start = Date.parse('2026-02-01T03:00:00.000Z') + index * 24 * hour;
  const days = [0, 1].map((day) => ({
    courseId,
    courseDayId: CourseDayIdSchema.parse(`course_day_cabinet_${pad(index)}_${day}`),
    dayOrder: day + 1,
    interval: {
      startsAt: timestampFromDate(new Date(start + day * 24 * hour)),
      endsAt: timestampFromDate(new Date(start + day * 24 * hour + 2 * hour)),
    },
    timeZone: 'Asia/Almaty',
    actualInstructorIds: [cabinetInstructorId],
    ...metadata,
  }));
  writes.set(`courses/${courseId}`, {
    courseId,
    title,
    lifecycle: archived ? 'archived' : 'active',
    price: 50_000,
    capacity: { totalSeats: 8, availableSeats: 7 },
    instructorRosterIds: [roster ? cabinetInstructorId : 'instructor_cabinet_foreign'],
    startAt: days[0]!.interval.startsAt,
    scheduleProjection: {
      courseDayCount: 2,
      finalCourseDayEndsAt: days[1]!.interval.endsAt,
      courseScheduleRevision: 1,
    },
    ...metadata,
  });
  days.forEach((day) => writes.set(`courses/${courseId}/days/${day.courseDayId}`, day));
}

export const cabinetRelationshipParticipantId = (index: number) =>
  ParticipantIdSchema.parse(`participant_cabinet_rel_${pad(index)}`);

/** Access by relationship; every fourth Participant is blocked by the manager. */
function addRelationship(writes: Writes, index: number) {
  const participantId = cabinetRelationshipParticipantId(index);
  addParticipant(writes, participantId, index, false);
  const pair = { participantId, instructorId: cabinetInstructorId };
  const instructorRelationshipId = instructorRelationshipIdFromPair(pair);
  const validFrom = timestampFromDate(new Date());
  writes.set(`instructor_relationships/${instructorRelationshipId}`, {
    instructorRelationshipId,
    ...pair,
    basis: {
      kind: 'guardian_permission',
      participantManagementId: managementId(participantId),
      grantedByAccountId: cabinetPayerId(index),
    },
    validFrom,
    expiresAt: instructorRelationshipExpiresAt(validFrom),
    status: 'active',
    ...metadata,
    createdAt: validFrom,
    updatedAt: validFrom,
  });
  if (index % 4 === 3) {
    const participantBlockId = participantBlockIdFromDirection({
      ...pair,
      createdByKind: 'participant_manager',
    });
    writes.set(`participant_blocks/${participantBlockId}`, {
      participantBlockId,
      ...pair,
      createdBy: {
        kind: 'participant_manager',
        accountId: cabinetPayerId(index),
        participantManagementId: managementId(participantId),
      },
      reason: 'Blocked',
      status: 'active',
      ...metadata,
    });
  }
}

export function cabinetDocuments(size: {
  readonly lessons?: number;
  /** Lessons after the finished ones that are still ahead. */
  readonly upcomingLessons?: number;
  readonly courses?: number;
  readonly archivedCourses?: number;
  /** By default titles follow the order of the CourseDays. */
  readonly courseTitle?: (index: number) => string;
  readonly relationships?: number;
}): Writes {
  const writes: Writes = new Map();
  writes.set(
    `users/${cabinetAdminAccountId}`,
    account(cabinetAdminAccountId, { role: 'admin', displayName: 'Cabinet Admin' })
  );
  writes.set(
    `users/${cabinetInstructorAccountId}`,
    account(cabinetInstructorAccountId, { instructorId: cabinetInstructorId, isInstructor: true })
  );
  writes.set(`instructors/${cabinetInstructorId}`, {
    id: cabinetInstructorId,
    name: 'Cabinet Coach',
    pricePerHourKZT: 10_000,
    isAvailable: true,
  });
  const finished = size.lessons ?? 0;
  for (let index = 0; index < finished + (size.upcomingLessons ?? 0); index += 1) {
    addLesson(writes, index, index >= finished);
  }
  const courseTitle = size.courseTitle ?? ((index: number) => `Course ${pad(index)}`);
  const archived = size.archivedCourses ?? 0;
  for (let index = 0; index < archived + (size.courses ?? 0); index += 1) {
    addCourse(writes, index, index < archived, courseTitle(index));
  }
  for (let index = 0; index < (size.relationships ?? 0); index += 1) addRelationship(writes, index);
  return writes;
}

export async function writeCabinetDocuments(firestore: Firestore, writes: Writes): Promise<void> {
  const entries = [...writes];
  for (let offset = 0; offset < entries.length; offset += 400) {
    const batch = firestore.batch();
    entries
      .slice(offset, offset + 400)
      .forEach(([path, data]) => batch.set(firestore.doc(path), data));
    await batch.commit();
  }
}

/** Only the collections of the fixture: the emulator is shared with other test files. */
export async function clearCabinetDocuments(firestore: Firestore): Promise<void> {
  for (const collection of [
    'users',
    'instructors',
    'participants',
    'participant_management',
    'participant_progress',
    'participant_blocks',
    'instructor_relationships',
    'bookings',
    'payments',
    'attendance',
    'guest_contacts',
    'admin_issues',
    'booking_change_requests',
    'courses',
  ]) {
    await firestore.recursiveDelete(firestore.collection(collection));
  }
}

export type CabinetRequestLog = {
  /** Requests sent to Firestore; a `getAll` is one. */
  requests: number;
  /** Documents returned. */
  documents: number;
  /** How many times a request started while no other was running. */
  waves: number;
};

/** Counts the requests of `run` and holds each of them for `delayMs`. */
export async function recordCabinetRequests<T>(
  firestore: Firestore,
  delayMs: number,
  run: () => Promise<T>
): Promise<CabinetRequestLog & { result: T; elapsedMs: number }> {
  const log: CabinetRequestLog = { requests: 0, documents: 0, waves: 0 };
  let running = 0;
  const track = async <R>(send: () => Promise<R>, count: (result: R) => number): Promise<R> => {
    log.requests += 1;
    if (running === 0) log.waves += 1;
    running += 1;
    try {
      const [result] = await Promise.all([
        send(),
        new Promise((resolve) => setTimeout(resolve, delayMs)),
      ]);
      log.documents += count(result);
      return result;
    } finally {
      running -= 1;
    }
  };
  // A CollectionReference is a Query, and a document `get` goes through `getAll`.
  const queryPrototype = Object.getPrototypeOf(
    Object.getPrototypeOf(firestore.collection('bookings'))
  ) as { get: () => Promise<{ size: number }> };
  const originalGet = queryPrototype.get;
  const originalGetAll = firestore.getAll;
  queryPrototype.get = function get(this: unknown) {
    return track(
      () => originalGet.call(this),
      (snapshot) => snapshot.size
    );
  };
  firestore.getAll = ((...refs: Parameters<Firestore['getAll']>) =>
    track(
      () => originalGetAll.apply(firestore, refs),
      (snapshots) => snapshots.length
    )) as Firestore['getAll'];
  const startedAt = performance.now();
  try {
    const result = await run();
    return { ...log, result, elapsedMs: performance.now() - startedAt };
  } finally {
    queryPrototype.get = originalGet;
    firestore.getAll = originalGetAll;
  }
}
