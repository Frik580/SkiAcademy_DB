import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  ATTENDANCE_IDENTITY_STRATEGY_VERSION,
  attendanceIdFromBookingIdentity,
  encodeInstructorCourseAssignmentReadModelCursor,
  INSTRUCTOR_COURSE_ASSIGNMENT_DISCOVERY_SCAN_CEILING,
  participantBlockIdFromDirection,
  ParticipantIdSchema,
  timestampFromDate,
  type OccurrenceId,
} from '@ski-academy/shared-domain';
import {
  addChangeRequest,
  cabinetAdminAccountId,
  cabinetBookingId,
  cabinetCourseId,
  cabinetDocuments,
  cabinetInstructorAccountId,
  cabinetInstructorId,
  cabinetNow,
  cabinetParticipantId,
  cabinetPayerId,
  cabinetRelationshipParticipantId,
  clearCabinetDocuments,
  recordCabinetRequests,
  writeCabinetDocuments,
} from './cabinetReadEmulatorFixtures';
import { queryBookingChangeRequestReadModels } from './bookingChangeRequestReadModels';
import { queryInstructorCourseAssignmentReadModels } from './instructorCourseAssignmentReadModels';
import {
  buildLessonBookingReadModel,
  loadAuthorizedAccountBookings,
  queryLessonBookingReadModels,
} from './lessonBookingReadModels';
import {
  ParticipantProgressReadDeniedError,
  queryParticipantProgressReadModels,
} from './participantProgressReadModels';
import { createReadModelRequestContext } from './readModelRequestContext';

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;
const DELAY_MS = 15;
const administratorActor = { kind: 'administrator' as const, accountId: cabinetAdminAccountId };
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);

let app: App;
let firestore: Firestore;

const instructorHistory = (pageSize: number, cursor?: string) =>
  queryLessonBookingReadModels(
    firestore,
    { scope: 'instructor_history', pageSize, ...(cursor ? { cursor } : {}) },
    { accountId: cabinetInstructorAccountId, instructorId: cabinetInstructorId, now: cabinetNow }
  );
const adminHistory = (pageSize: number, cursor?: string) =>
  queryLessonBookingReadModels(
    firestore,
    { scope: 'admin_history', pageSize, ...(cursor ? { cursor } : {}) },
    { accountId: cabinetAdminAccountId, administratorActor, now: cabinetNow }
  );
const familyAccountId = cabinetPayerId(0);
const accountLessons = (
  scope: 'account_history' | 'account_hot',
  pageSize: number,
  cursor?: string
) =>
  queryLessonBookingReadModels(
    firestore,
    { scope, pageSize, ...(cursor ? { cursor } : {}) },
    { accountId: familyAccountId, now: cabinetNow }
  );
/**
 * One Account manages the Participants of every lesson but the guest ones and
 * lesson 7; the second Participant of lesson 6 belongs to somebody else.
 */
function familyDocuments(size: Parameters<typeof cabinetDocuments>[0]) {
  const documents = cabinetDocuments(size);
  for (const [path, data] of documents) {
    if (!path.startsWith('participant_management/')) continue;
    const participantId = String(data.participantId);
    if (participantId === cabinetParticipantId(7) || participantId === cabinetParticipantId(6, 'b'))
      continue;
    documents.set(path, { ...data, accountId: familyAccountId });
  }
  return documents;
}
/** Lessons of one Account with four Participants, as a family calendar has them. */
function calendarDocuments(lessons: number) {
  const documents = familyDocuments({ lessons });
  const people = [1, 2, 5, 8].map((index) => cabinetParticipantId(index));
  for (const [path, data] of documents) {
    if (!path.startsWith('participant_management/')) continue;
    if (people.some((id) => id === data.participantId)) continue;
    documents.set(path, { ...data, accountId: cabinetPayerId(1) });
  }
  for (let index = 0; index < lessons; index += 1) {
    const path = `bookings/${cabinetBookingId(index)}`;
    const booking = documents.get(path)!;
    const occurrence = booking.occurrence as { occurrenceId: OccurrenceId };
    const participantIds =
      index % 3 === 0 ? [people[index % 4]!, people[(index + 1) % 4]!] : [people[index % 4]!];
    documents.set(path, {
      ...booking,
      party: { kind: participantIds.length > 1 ? 'family_group' : 'individual', participantIds },
      occurrence: {
        ...occurrence,
        serviceParty: {
          ...(booking.occurrence as { serviceParty: object }).serviceParty,
          participantIds,
        },
      },
    });
    if (index % 2) continue;
    const subject = {
      subjectKind: 'booking' as const,
      occurrenceId: occurrence.occurrenceId,
      participantId: participantIds[0]!,
    };
    const attendanceId = attendanceIdFromBookingIdentity({
      strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
      ...subject,
    });
    documents.set(`attendance/${attendanceId}`, {
      attendanceId,
      subject: { ...subject, bookingId: cabinetBookingId(index) },
      attendanceStatus: index % 4 ? 'present' : 'absent',
      recordedBy: { kind: 'instructor', instructorId: cabinetInstructorId },
      recordedAt: timestampFromDate(cabinetNow),
      lastChangedBy: { kind: 'instructor', instructorId: cabinetInstructorId },
      updatedAt: timestampFromDate(cabinetNow),
      revision: 1,
      correlationId: 'correlation_cabinet_read',
    });
  }
  return documents;
}
const calendar = (from: string, to: string) =>
  queryLessonBookingReadModels(
    firestore,
    {
      scope: 'account_calendar_month',
      rangeStart: timestampFromDate(new Date(from)),
      rangeEnd: timestampFromDate(new Date(to)),
    },
    { accountId: familyAccountId, now: cabinetNow }
  );

const instructorChangeRequests = () =>
  queryBookingChangeRequestReadModels(
    firestore,
    { scope: 'instructor_open' },
    { accountId: cabinetInstructorAccountId, instructorId: cabinetInstructorId }
  );
const instructorProgress = (participantIds: readonly string[]) =>
  queryParticipantProgressReadModels(
    firestore,
    {
      scope: 'instructor',
      participantIds: participantIds.map((id) => ParticipantIdSchema.parse(id)),
    },
    { accountId: cabinetInstructorAccountId, instructorId: cabinetInstructorId }
  );
const courseAssignments = (pageSize: number, cursor?: string) =>
  queryInstructorCourseAssignmentReadModels(
    firestore,
    { scope: 'instructor_assigned', pageSize, ...(cursor ? { cursor } : {}) },
    { instructorId: cabinetInstructorId }
  );

async function readAllPages<T>(
  read: (cursor?: string) => Promise<{ items: readonly T[]; nextCursor?: string }>
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

describeEmulator('cabinet reads in batches (CA-PERF-05-3A)', () => {
  beforeAll(() => {
    app = getApps()[0] ?? initializeApp({ projectId: 'demo-ski-school-e2e' });
    firestore = getFirestore(app);
  });
  beforeEach(async () => {
    await clearCabinetDocuments(firestore);
  });
  afterAll(async () => {
    await clearCabinetDocuments(firestore);
    await deleteApp(app);
  });

  it('sends the same number of requests for 4 and for 24 lessons', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ lessons: 24 }));
    for (const read of [instructorHistory, adminHistory]) {
      const small = await recordCabinetRequests(firestore, 0, () => read(4));
      const large = await recordCabinetRequests(firestore, 0, () => read(24));
      expect(small.result.items).toHaveLength(4);
      expect(large.result.items).toHaveLength(24);
      expect(large.requests).toBeLessThanOrEqual(small.requests + 1);
    }
    const requests = await recordCabinetRequests(firestore, DELAY_MS, instructorChangeRequests);
    expect(requests.requests).toBeLessThanOrEqual(3);
  }, 30_000);

  it('sends the same number of requests for 4 and for 20 lessons of an Account', async () => {
    await writeCabinetDocuments(firestore, familyDocuments({ lessons: 27, upcomingLessons: 27 }));
    for (const scope of ['account_history', 'account_hot'] as const) {
      const small = await recordCabinetRequests(firestore, DELAY_MS, () =>
        accountLessons(scope, 4)
      );
      const large = await recordCabinetRequests(firestore, DELAY_MS, () =>
        accountLessons(scope, 20)
      );
      expect(small.result.items).toHaveLength(4);
      expect(large.result.items).toHaveLength(20);
      expect(large.requests).toBeLessThanOrEqual(small.requests + 1);
      expect(large.waves).toBe(small.waves);
    }
  }, 30_000);

  it('reads a calendar of 20, 100 and 300 lessons with the same waits', async () => {
    const waves: number[] = [];
    for (const lessons of [20, 100, 300]) {
      await writeCabinetDocuments(firestore, calendarDocuments(lessons));
      const read = await recordCabinetRequests(firestore, DELAY_MS, () =>
        calendar('2026-02-01T00:00:00Z', '2026-08-01T00:00:00Z')
      );
      expect(read.result.hasMore).toBe(false);
      expect(read.result.items.map(({ bookingId }) => bookingId)).toEqual(
        range(0, lessons).map(cabinetBookingId)
      );
      // Batches of 100 documents: 300 lessons add requests, not waits.
      expect(read.requests).toBeLessThanOrEqual(20);
      waves.push(read.waves);
    }
    expect(new Set(waves).size).toBe(1);
  }, 60_000);

  it('returns a calendar month exactly as one by one, with its edges and only own lessons', async () => {
    const documents = calendarDocuments(60);
    const foreign = documents.get(`bookings/${cabinetBookingId(40)}`)!;
    documents.set(`bookings/${cabinetBookingId(40)}`, {
      ...foreign,
      party: { kind: 'individual', participantIds: [cabinetParticipantId(7)] },
    });
    // Together with a Participant of another Account, who has attendance of their own.
    const shared = documents.get(`bookings/${cabinetBookingId(10)}`)!;
    const sharedIds = [cabinetParticipantId(1), cabinetParticipantId(7)];
    const sharedOccurrence = shared.occurrence as { occurrenceId: OccurrenceId };
    documents.set(`bookings/${cabinetBookingId(10)}`, {
      ...shared,
      party: { kind: 'family_group', participantIds: sharedIds },
      occurrence: {
        ...sharedOccurrence,
        serviceParty: { participantIds: sharedIds, frozenAt: timestampFromDate(cabinetNow) },
      },
    });
    const foreignAttendanceId = attendanceIdFromBookingIdentity({
      strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
      subjectKind: 'booking',
      occurrenceId: sharedOccurrence.occurrenceId,
      participantId: cabinetParticipantId(7),
    });
    // Reading it would fail the request: it is not a valid record.
    documents.set(`attendance/${foreignAttendanceId}`, { attendanceId: 'broken' });
    // Starts before the month and ends inside it; the next one ends a second before it.
    const at = (index: number, startsAt: string, endsAt: string) => {
      const booking = documents.get(`bookings/${cabinetBookingId(index)}`)!;
      const interval = {
        startsAt: timestampFromDate(new Date(startsAt)),
        endsAt: timestampFromDate(new Date(endsAt)),
      };
      documents.set(`bookings/${cabinetBookingId(index)}`, {
        ...booking,
        occurrence: { ...(booking.occurrence as object), interval },
      });
    };
    // February in Almaty starts at 19:00 UTC.
    at(0, '2026-01-31T18:30:00Z', '2026-01-31T19:30:00Z');
    at(1, '2026-01-31T17:59:00Z', '2026-01-31T18:59:59Z');
    at(2, '2026-02-28T18:59:00Z', '2026-02-28T19:59:00Z');
    at(3, '2026-02-28T19:00:00Z', '2026-02-28T20:00:00Z');
    await writeCabinetDocuments(firestore, documents);

    const month = await calendar('2026-01-31T19:00:00Z', '2026-02-28T19:00:00Z');
    const ids = month.items.map(({ bookingId }) => bookingId);
    expect(ids[0]).toBe(cabinetBookingId(0));
    expect(ids.at(-1)).toBe(cabinetBookingId(2));
    for (const index of [1, 3, 40]) expect(ids).not.toContain(cabinetBookingId(index));
    expect(ids).toHaveLength(53);

    const mixed = month.items.find(({ bookingId }) => bookingId === cabinetBookingId(10));
    expect(mixed?.managedParticipantAttendance?.map(({ participantId }) => participantId)).toEqual([
      cabinetParticipantId(1),
    ]);

    const all = await loadAuthorizedAccountBookings(firestore, familyAccountId);
    const byId = new Map(all.map((booking) => [booking.bookingId, booking]));
    const oneByOne = [];
    for (const id of ids) {
      oneByOne.push(
        await buildLessonBookingReadModel(firestore, familyAccountId, byId.get(id)!, {
          now: timestampFromDate(cabinetNow),
        })
      );
    }
    expect(month.items).toEqual(oneByOne);
    expect(
      month.items
        .flatMap((item) => item.managedParticipantAttendance ?? [])
        .filter(({ attendanceStatus }) => attendanceStatus)
    ).not.toHaveLength(0);
  }, 60_000);

  it('fails the calendar when a stored attendance does not belong to its lesson', async () => {
    const documents = calendarDocuments(12);
    const [path, attendance] = [...documents]
      .filter(([name, data]) => name.startsWith('attendance/') && 'subject' in data)
      .at(-1)!;
    documents.set(path, {
      ...attendance,
      subject: { ...(attendance.subject as object), bookingId: cabinetBookingId(11) },
    });
    await writeCabinetDocuments(firestore, documents);
    await expect(calendar('2026-02-01T00:00:00Z', '2026-08-01T00:00:00Z')).rejects.toThrow(
      `read integrity failure: ${path}`
    );
  });

  it('returns the lessons of an Account exactly as one by one', async () => {
    const documents = familyDocuments({ lessons: 17, upcomingLessons: 6 });
    // Two instructors; one is blocked for the Participant of an upcoming lesson.
    const second = 'instructor_cabinet_second';
    documents.set(`instructors/${second}`, {
      ...documents.get(`instructors/${cabinetInstructorId}`)!,
      id: second,
      name: 'Second Coach',
    });
    for (const index of [1, 2, 18]) {
      const path = `bookings/${cabinetBookingId(index)}`;
      const booking = documents.get(path)!;
      documents.set(path, {
        ...booking,
        occurrence: { ...(booking.occurrence as Record<string, unknown>), instructorId: second },
      });
    }
    // A lesson whose instructor is gone is left out.
    const lost = `bookings/${cabinetBookingId(3)}`;
    documents.set(lost, {
      ...documents.get(lost)!,
      occurrence: {
        ...(documents.get(lost)!.occurrence as Record<string, unknown>),
        instructorId: 'instructor_cabinet_missing',
      },
    });
    const pair = { participantId: cabinetParticipantId(17), instructorId: cabinetInstructorId };
    const participantBlockId = participantBlockIdFromDirection({
      ...pair,
      createdByKind: 'instructor',
    });
    documents.set(`participant_blocks/${participantBlockId}`, {
      participantBlockId,
      ...pair,
      createdBy: { kind: 'instructor', instructorId: cabinetInstructorId },
      reason: 'Blocked',
      status: 'active',
      revision: 1,
      createdAt: timestampFromDate(new Date('2026-01-01T00:00:00.000Z')),
      updatedAt: timestampFromDate(new Date('2026-01-01T00:00:00.000Z')),
      audit: documents.get(lost)!.audit,
    });
    await writeCabinetDocuments(firestore, documents);

    const bookings = await loadAuthorizedAccountBookings(firestore, familyAccountId);
    const single = [];
    for (const booking of bookings) {
      // Without a shared context nothing is loaded in advance.
      const item = await buildLessonBookingReadModel(firestore, familyAccountId, booking, {
        now: timestampFromDate(cabinetNow),
      });
      if (item) single.push(item);
    }
    const history = await readAllPages((cursor) => accountLessons('account_history', 5, cursor));
    const hot = await readAllPages((cursor) => accountLessons('account_hot', 5, cursor));
    const own = (index: number) => index % 5 !== 4 && index !== 7 && index !== 3;
    const ids = (items: readonly { bookingId: string }[]) =>
      items.map((item) => item.bookingId).sort();
    expect(ids(history)).toEqual(range(0, 17).filter(own).map(cabinetBookingId));
    expect(ids(hot)).toEqual(range(17, 23).filter(own).map(cabinetBookingId));
    const byId = (left: { bookingId: string }, right: { bookingId: string }) =>
      left.bookingId.localeCompare(right.bookingId);
    expect([...history, ...hot].sort(byId)).toEqual(single.sort(byId));
    // The attendance of a Participant of another Account is not in the answer.
    const shared = history.find((item) => item.bookingId === cabinetBookingId(6))!;
    expect(shared.managedParticipantAttendance.map((item) => item.participantId)).toEqual([
      cabinetParticipantId(6),
    ]);
  }, 60_000);

  it('does not read the attendance of a Participant of another Account', async () => {
    await writeCabinetDocuments(firestore, familyDocuments({ lessons: 7 }));
    const read: string[] = [];
    const getAll = firestore.getAll;
    firestore.getAll = ((...refs: Parameters<typeof getAll>) => {
      refs.forEach((ref) => 'path' in ref && read.push(ref.path));
      return getAll.apply(firestore, refs);
    }) as typeof getAll;
    try {
      await accountLessons('account_history', 25);
    } finally {
      firestore.getAll = getAll;
    }
    // Lessons 0 and 3 have two own Participants, 1, 2, 5 one, 6 one of two.
    expect(new Set(read.filter((path) => path.startsWith('attendance/'))).size).toBe(8);
    expect(read).toHaveLength(new Set(read).size);
  }, 30_000);

  it('returns every lesson once, in order and with its own records', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ lessons: 17 }));
    const byIndex = (left: number, right: number) =>
      // Two lessons end at the same time: then the smaller bookingId comes first.
      Math.floor(right / 2) - Math.floor(left / 2) || left - right;
    const expected = range(0, 17).sort(byIndex).map(cabinetBookingId);

    const instructorItems = await readAllPages((cursor) => instructorHistory(5, cursor));
    const adminItems = await readAllPages((cursor) => adminHistory(5, cursor));
    expect(instructorItems.map((item) => item.bookingId)).toEqual(expected);
    expect(adminItems.map((item) => item.bookingId)).toEqual(expected);

    for (const item of adminItems) {
      const index = Number(item.bookingId.slice(-3));
      expect(item.participants.map((participant) => participant.participantId)).toEqual(
        index % 5 !== 4 && index % 3 === 0
          ? [cabinetParticipantId(index), cabinetParticipantId(index, 'b')]
          : [cabinetParticipantId(index)]
      );
      expect(JSON.stringify(item)).not.toContain('_test');
    }
    // The instructor never receives the money or the guest contact.
    expect(JSON.stringify(instructorItems)).not.toMatch(/outstandingAmount|\+7700000/);
  }, 30_000);

  it('fails the whole admin page when one Payment belongs to another lesson', async () => {
    const documents = cabinetDocuments({ lessons: 6 });
    const path = [...documents.keys()].find((key) => key.startsWith('payments/'))!;
    documents.set(path, { ...documents.get(path)!, subjectId: cabinetBookingId(5) });
    await writeCabinetDocuments(firestore, documents);
    await expect(adminHistory(25)).rejects.toThrow('integrity failure: payments/');
    await expect(instructorHistory(25)).resolves.toMatchObject({ hasMore: false });
  });

  it('returns only open LIVE change requests of the own lessons', async () => {
    const documents = cabinetDocuments({ lessons: 9 });
    const foreign = documents.get(`bookings/${cabinetBookingId(2)}`)!;
    documents.set(`bookings/${cabinetBookingId(2)}`, {
      ...foreign,
      occurrence: {
        ...(foreign.occurrence as Record<string, unknown>),
        instructorId: 'instructor_cabinet_foreign',
      },
    });
    await writeCabinetDocuments(firestore, documents);
    const { items } = await instructorChangeRequests();
    expect(items.map((item) => String(item.requestId).slice(-10)).sort()).toEqual(
      ['000_open', '000_second', '004_open', '004_second', '006_open', '008_open', '008_second']
        .map((suffix) => `booking_change_request_cabinet_${suffix}`.slice(-10))
        .sort()
    );
  });

  it('keeps the limit of 10 change requests per lesson when a batch is full', async () => {
    const documents = cabinetDocuments({ lessons: 2 });
    for (const lesson of [0, 1]) {
      for (const index of range(0, 14)) {
        addChangeRequest(documents, lesson, `x${String(index).padStart(2, '0')}`, {
          status: 'open',
        });
      }
    }
    await writeCabinetDocuments(firestore, documents);
    const ids = [cabinetBookingId(0), cabinetBookingId(1)];
    const batched = await createReadModelRequestContext(firestore).loadBookingChangeRequests(ids);
    const single = await Promise.all(
      ids.map((id) =>
        firestore.collection('booking_change_requests').where('bookingId', '==', id).limit(10).get()
      )
    );
    expect(batched.map((docs) => docs.map((doc) => doc.id))).toEqual(
      single.map((snapshot) => snapshot.docs.map((doc) => doc.id))
    );
  });

  it('limits a lesson with many change requests inside a batch that is not full', async () => {
    const documents = cabinetDocuments({ lessons: 3 });
    for (const index of range(0, 14)) {
      addChangeRequest(documents, 1, `x${String(index).padStart(2, '0')}`, { status: 'open' });
    }
    await writeCabinetDocuments(firestore, documents);
    // A repeated id keeps its place: the callers match the result by position.
    const ids = [1, 1, 0, 2].map(cabinetBookingId);
    const read = await recordCabinetRequests(firestore, 0, () =>
      createReadModelRequestContext(firestore).loadBookingChangeRequests(ids)
    );
    expect(read.requests).toBe(1);
    const single = await Promise.all(
      ids.map((id) =>
        firestore.collection('booking_change_requests').where('bookingId', '==', id).limit(10).get()
      )
    );
    expect(read.result[0]).toHaveLength(10);
    expect(read.result.map((docs) => docs.map((doc) => doc.id))).toEqual(
      single.map((snapshot) => snapshot.docs.map((doc) => doc.id))
    );
  });

  it('decides progress access per Participant and never returns a foreign one', async () => {
    const documents = cabinetDocuments({ lessons: 3, relationships: 8 });
    const foreign = cabinetParticipantId(1);
    const booking = documents.get(`bookings/${cabinetBookingId(1)}`)!;
    documents.set(`bookings/${cabinetBookingId(1)}`, {
      ...booking,
      occurrence: {
        ...(booking.occurrence as Record<string, unknown>),
        instructorId: 'instructor_cabinet_foreign',
      },
    });
    await writeCabinetDocuments(firestore, documents);

    const related = range(0, 8).map(cabinetRelationshipParticipantId);
    const { items } = await instructorProgress([foreign, ...related, 'participant_missing']);
    expect(items.map((item) => item.participantId)).toEqual(
      related.filter((_, index) => index % 4 !== 3)
    );
    await expect(instructorProgress([foreign])).rejects.toBeInstanceOf(
      ParticipantProgressReadDeniedError
    );
    await expect(instructorProgress([related[3]!])).rejects.toBeInstanceOf(
      ParticipantProgressReadDeniedError
    );
  });

  it('checks progress access of 32 Participants with the requests of 2', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ relationships: 43 }));
    const related = range(0, 43)
      .filter((index) => index % 4 !== 3)
      .map(cabinetRelationshipParticipantId);
    const small = await recordCabinetRequests(firestore, 0, () =>
      instructorProgress(related.slice(0, 2))
    );
    const large = await recordCabinetRequests(firestore, 0, () =>
      instructorProgress(related.slice(0, 32))
    );
    expect(large.result.items).toHaveLength(32);
    expect(large.requests).toBe(small.requests);
  }, 30_000);

  it('finds the same Courses for any page size, without one wait per Course', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ archivedCourses: 6, courses: 20 }));
    const whole = await recordCabinetRequests(firestore, DELAY_MS, () => courseAssignments(25));
    expect(whole.result).toMatchObject({ hasMore: false });
    expect(whole.result.items.map((item) => item.courseId).sort()).toEqual(
      range(6, 26).map(cabinetCourseId).sort()
    );
    expect(whole.waves).toBeLessThanOrEqual(8);
    const byPages = await readAllPages((cursor) => courseAssignments(7, cursor));
    // A page is sorted by title; between pages the Courses of the roster come first.
    const byTitle = [...byPages].sort((left, right) => left.title.localeCompare(right.title));
    expect(byTitle).toEqual(whole.result.items);
  }, 30_000);

  it.each([
    ['titles against the order of the days', (index: number) => `Course ${(index * 7) % 101}`],
    ['one title for all', () => 'Same title'],
    [
      'titles in mixed case and alphabets',
      (index: number) =>
        `${['Zeta', 'alpha', 'Бета', 'beta', 'ёлка', 'Ärger'][index % 6]} ${index}`,
    ],
  ])(
    'returns every assigned Course exactly once: %s',
    async (_name, courseTitle) => {
      const documents = cabinetDocuments({ archivedCourses: 5, courses: 20, courseTitle });
      await writeCabinetDocuments(firestore, documents);
      const expected = range(5, 25).map(cabinetCourseId);
      for (const pageSize of [1, 3, 7, 25]) {
        const items = await readAllPages((cursor) => courseAssignments(pageSize, cursor));
        expect(items.map((item) => item.courseId).sort(), `page size ${pageSize}`).toEqual(
          expected
        );
      }
    },
    60_000
  );

  it('returns a Course whose first CourseDay is not a day of this instructor', async () => {
    const documents = cabinetDocuments({ courses: 9 });
    const changeFirstDay = (index: number, change: Record<string, unknown>) => {
      const path = [...documents.keys()].find((key) =>
        key.startsWith(`courses/${cabinetCourseId(index)}/days/`)
      )!;
      documents.set(path, { ...documents.get(path)!, ...change });
    };
    const foreign = { actualInstructorIds: ['instructor_cabinet_foreign'] };
    changeFirstDay(1, foreign); // on the roster
    changeFirstDay(2, foreign);
    changeFirstDay(4, { dataScope: 'test', testSessionId: 'test_session_cabinet_01' });
    // Both CourseDays start together: then the smaller id is the first one.
    const days = [...documents.keys()].filter((key) =>
      key.startsWith(`courses/${cabinetCourseId(6)}/days/`)
    );
    documents.set(days[1]!, {
      ...documents.get(days[1]!)!,
      interval: documents.get(days[0]!)!.interval,
    });
    await writeCabinetDocuments(firestore, documents);
    for (const pageSize of [1, 2, 25]) {
      const items = await readAllPages((cursor) => courseAssignments(pageSize, cursor));
      expect(items.map((item) => item.courseId).sort()).toEqual(range(0, 9).map(cabinetCourseId));
    }
  }, 30_000);

  it('fills the first page from the roster when old CourseDays exceed the scan ceiling', async () => {
    const archivedCourses = INSTRUCTOR_COURSE_ASSIGNMENT_DISCOVERY_SCAN_CEILING / 2 + 5;
    await writeCabinetDocuments(firestore, cabinetDocuments({ archivedCourses, courses: 10 }));
    const active = range(archivedCourses, archivedCourses + 10);
    const first = await courseAssignments(25);
    expect(first.items.map((item) => item.courseId).sort()).toEqual(
      active.filter((index) => index % 2 === 1).map(cabinetCourseId)
    );
    expect(first).toMatchObject({ hasMore: true, discoveryScanIncomplete: true });
    const second = await courseAssignments(25, first.nextCursor);
    expect(second.items.map((item) => item.courseId).sort()).toEqual(
      active.filter((index) => index % 2 === 0).map(cabinetCourseId)
    );
    expect(second.hasMore).toBe(false);
  }, 30_000);

  it('is not confused by CourseDays with wrong identity or a native startsAt', async () => {
    const documents = cabinetDocuments({ courses: 9 });
    const days = (index: number) =>
      [...documents.keys()].filter((key) =>
        key.startsWith(`courses/${cabinetCourseId(index)}/days/`)
      );
    const change = (path: string, data: Record<string, unknown>) =>
      documents.set(path, { ...documents.get(path)!, ...data });
    // Course 0: the first day names another Course. Course 2: a native Timestamp.
    change(days(0)[0]!, { courseId: cabinetCourseId(4) });
    const interval = documents.get(days(2)[0]!)!.interval as {
      startsAt: { seconds: number };
    };
    change(days(2)[0]!, {
      interval: { ...interval, startsAt: new Timestamp(interval.startsAt.seconds, 0) },
    });
    // Course 6: both documents carry the same courseDayId.
    change(days(6)[1]!, { courseDayId: documents.get(days(6)[0]!)!.courseDayId });
    await writeCabinetDocuments(firestore, documents);
    for (const pageSize of [1, 25]) {
      const items = await readAllPages((cursor) => courseAssignments(pageSize, cursor));
      expect(items.map((item) => item.courseId).sort()).toEqual(range(0, 9).map(cabinetCourseId));
    }
  }, 30_000);

  it('passes stored titles with outer spaces', async () => {
    const courseTitle = (index: number) => (index % 3 ? 'Alpha ' : ` Zed ${index}`);
    await writeCabinetDocuments(firestore, cabinetDocuments({ courses: 12, courseTitle }));
    for (const pageSize of [1, 5]) {
      const items = await readAllPages((cursor) => courseAssignments(pageSize, cursor));
      expect(items.map((item) => item.courseId).sort()).toEqual(range(0, 12).map(cabinetCourseId));
    }
  }, 30_000);

  it('accepts a cursor of the previous version and does not skip Courses by its title', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ courses: 6 }));
    const cursor = encodeInstructorCourseAssignmentReadModelCursor({
      instructorId: cabinetInstructorId,
      readScope: { dataScope: 'live' },
      roster: { exhausted: true },
      days: { exhausted: false },
      lastEmitted: { title: 'Course 999', courseId: cabinetCourseId(5) },
    });
    const { items, hasMore } = await courseAssignments(25, cursor);
    expect(items.map((item) => item.courseId)).toEqual([0, 2, 4].map(cabinetCourseId));
    expect(hasMore).toBe(false);
  });

  it('does not read the CourseDays of roster Courses again when their days come up', async () => {
    const courses = 24;
    await writeCabinetDocuments(
      firestore,
      cabinetDocuments({
        courses,
        // The first CourseDays belong to the last titles.
        courseTitle: (index) => `Course ${String(99 - index)}`,
      })
    );
    const first = await courseAssignments(8);
    const second = await recordCabinetRequests(firestore, 0, () =>
      courseAssignments(8, first.nextCursor)
    );
    const emitted = new Set(first.items.map((item) => item.courseId));
    expect(second.result.items.some((item) => emitted.has(item.courseId))).toBe(false);
    // All CourseDays (2 each), found Courses and their own CourseDays, with one page to spare.
    expect(second.documents).toBeLessThanOrEqual(courses * 2 + courses + 8 * 4);
  }, 30_000);

  it('does not read the CourseDays of archived Courses', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ archivedCourses: 12, courses: 2 }));
    const read = await recordCabinetRequests(firestore, 0, () => courseAssignments(25));
    expect(read.result.items).toHaveLength(2);
    expect(read.requests).toBeLessThanOrEqual(10);
  }, 30_000);
});
