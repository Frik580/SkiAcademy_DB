import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { ParticipantIdSchema } from '@ski-academy/shared-domain';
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
  cabinetRelationshipParticipantId,
  clearCabinetDocuments,
  recordCabinetRequests,
  writeCabinetDocuments,
} from './cabinetReadEmulatorFixtures';
import { queryBookingChangeRequestReadModels } from './bookingChangeRequestReadModels';
import { queryInstructorCourseAssignmentReadModels } from './instructorCourseAssignmentReadModels';
import { queryLessonBookingReadModels } from './lessonBookingReadModels';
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
    expect(byPages).toEqual(whole.result.items);
  }, 30_000);

  it('does not read the CourseDays of Courses that earlier pages have passed', async () => {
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
