import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  bookingIsCompletedService,
  bookingIsNoShowOutcome,
  drainPagedReadModelItems,
  isLessonBookingHot,
  timestampFromDate,
  type Booking,
  type LessonBookingReadModel,
} from '@ski-academy/shared-domain';
import {
  cabinetAdminAccountId,
  cabinetBookingId,
  cabinetDocuments,
  cabinetInstructorId,
  cabinetNow,
  clearCabinetDocuments,
  recordCabinetRequests,
  writeCabinetDocuments,
} from './cabinetReadEmulatorFixtures';
import { queryLessonBookingReadModels } from './lessonBookingReadModels';

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;
const options = {
  accountId: cabinetAdminAccountId,
  administratorActor: { kind: 'administrator' as const, accountId: cabinetAdminAccountId },
  now: cabinetNow,
};
type Writes = ReturnType<typeof cabinetDocuments>;

let app: App;
let firestore: Firestore;

const drain = (scope: 'admin_hot' | 'admin_history', pageSize = 25) =>
  drainPagedReadModelItems<LessonBookingReadModel>({
    fetchPage: (cursor) =>
      queryLessonBookingReadModels(
        firestore,
        { scope, pageSize, ...(cursor ? { cursor } : {}) },
        options
      ),
  });

const serverTotals = async () =>
  (await queryLessonBookingReadModels(firestore, { scope: 'admin_outcome_totals' }, options))
    .outcomeTotals;

/** The calculation the browser did before CA-PERF-09: every page of both lists. */
async function browserTotals() {
  const merged = new Map<string, LessonBookingReadModel>();
  for (const item of [...(await drain('admin_hot')), ...(await drain('admin_history'))]) {
    const cached = merged.get(item.bookingId);
    if (!cached || item.revision >= cached.revision) merged.set(item.bookingId, item);
  }
  const statuses = [...merged.values()].map((item) => item.lifecycle.status);
  return {
    completed: statuses.filter(bookingIsCompletedService).length,
    noShow: statuses.filter(bookingIsNoShowOutcome).length,
  };
}

function patchLesson(writes: Writes, index: number, patch: Record<string, unknown>) {
  const path = `bookings/${cabinetBookingId(index)}`;
  writes.set(path, { ...writes.get(path)!, ...patch });
}

function moveToInstructor(writes: Writes, index: number, instructorId: string) {
  const { occurrence } = writes.get(`bookings/${cabinetBookingId(index)}`)!;
  patchLesson(writes, index, {
    occurrence: { ...(occurrence as Record<string, unknown>), instructorId },
  });
}

/** Between the creation and the update of every finished lesson, as the schema requires. */
const at = timestampFromDate(new Date('2026-01-15T09:00:00.000Z'));
const archival = { isDeleted: true, deletedAt: at };
const testScope = { dataScope: 'test', testSessionId: 'test_session_totals_01' };

describeEmulator('admin lesson outcome totals', () => {
  beforeAll(() => {
    app =
      getApps().find((candidate) => candidate.name === 'lesson-outcome-totals') ??
      initializeApp({ projectId: 'demo-ski-school-e2e' }, 'lesson-outcome-totals');
    firestore = getFirestore(app);
  });
  beforeEach(() => clearCabinetDocuments(firestore), 60_000);
  afterAll(async () => {
    await clearCabinetDocuments(firestore);
    await deleteApp(app);
  }, 60_000);

  it('matches the former browser calculation on every kind of lesson', async () => {
    const writes = cabinetDocuments({ lessons: 40, upcomingLessons: 30 });
    for (const index of [1, 6, 11, 16]) {
      patchLesson(writes, index, { lifecycle: { status: 'no_show', noShowAt: at } });
    }
    patchLesson(writes, 2, {
      lifecycle: {
        status: 'cancelled',
        cancelledAt: at,
        reasonCode: 'administrator_cancelled',
      },
    });
    // Finished by the clock, without Attendance: neither completed nor a no-show.
    patchLesson(writes, 3, { lifecycle: { status: 'confirmed' } });
    patchLesson(writes, 5, { dataScope: 'live' });
    patchLesson(writes, 7, testScope);
    patchLesson(writes, 8, { archival });
    patchLesson(writes, 9, { ...testScope, archival });
    patchLesson(writes, 11, { archival });
    // Deleted from the catalog, unreadable in it, and enough Instructors for three queries.
    moveToInstructor(writes, 10, 'instructor_cabinet_deleted');
    moveToInstructor(writes, 12, 'instructor_cabinet_unreadable');
    writes.set('instructors/instructor_cabinet_unreadable', { name: 'No price' });
    for (let index = 0; index < 64; index += 1) {
      const id = `instructor_cabinet_x${String(index).padStart(2, '0')}`;
      writes.set(`instructors/${id}`, { id, name: `Coach ${index}`, pricePerHourKZT: 1 });
    }
    moveToInstructor(writes, 13, 'instructor_cabinet_x00');
    moveToInstructor(writes, 15, 'instructor_cabinet_x31');
    moveToInstructor(writes, 16, 'instructor_cabinet_x63');
    // A record of the old format has no canonical lifecycle.
    writes.set('bookings/legacy_cabinet_01', { status: 'completed', instructorId: 'x' });
    await writeCabinetDocuments(firestore, writes);

    const totals = await serverTotals();
    expect(totals).toEqual(await browserTotals());
    // 40 finished - 4 no-show - cancelled - confirmed - 3 hidden - 2 without an Instructor.
    expect(totals).toEqual({ completed: 29, noShow: 3 });
  }, 60_000);

  it('moves one lesson when Attendance is corrected, and is zero without data', async () => {
    expect(await serverTotals()).toEqual({ completed: 0, noShow: 0 });
    const writes = cabinetDocuments({ lessons: 4 });
    await writeCabinetDocuments(firestore, writes);
    expect(await serverTotals()).toEqual({ completed: 4, noShow: 0 });
    patchLesson(writes, 0, { lifecycle: { status: 'no_show', noShowAt: at }, revision: 2 });
    await writeCabinetDocuments(firestore, writes);
    expect(await serverTotals()).toEqual({ completed: 3, noShow: 1 });
  }, 60_000);

  it('returns no totals without an administrator', async () => {
    await writeCabinetDocuments(firestore, cabinetDocuments({ lessons: 2 }));
    const result = await queryLessonBookingReadModels(
      firestore,
      { scope: 'admin_outcome_totals' },
      { accountId: cabinetAdminAccountId, instructorId: cabinetInstructorId }
    );
    expect(result).toEqual({ scope: 'admin_outcome_totals', items: [], hasMore: false });
  });

  it('lists the same current lessons in the same order as a scan of every lesson', async () => {
    const writes = cabinetDocuments({ lessons: 30, upcomingLessons: 30 });
    const now = timestampFromDate(cabinetNow);
    const endingAt = (index: number, endsAt: typeof now, lifecycle: Record<string, unknown>) => {
      const { occurrence } = writes.get(`bookings/${cabinetBookingId(index)}`)!;
      const value = occurrence as { interval: Record<string, unknown> };
      patchLesson(writes, index, {
        lifecycle,
        occurrence: { ...value, interval: { ...value.interval, endsAt } },
      });
    };
    // The last moment that is still current, and a lesson that ended a second earlier.
    endingAt(0, now, { status: 'confirmed' });
    endingAt(1, { ...now, seconds: now.seconds - 1 }, { status: 'confirmed' });
    patchLesson(writes, 31, {
      lifecycle: { status: 'pending_cancellation', requestedAt: at },
      updatedAt: at,
    });
    patchLesson(writes, 33, {
      lifecycle: { status: 'completed', completedAt: at },
      updatedAt: at,
    });
    patchLesson(writes, 35, testScope);
    patchLesson(writes, 36, { archival, updatedAt: at });
    // Different update times, so that the order is not only the identifier.
    for (const index of [40, 47, 53]) {
      patchLesson(writes, index, { updatedAt: { seconds: at.seconds + index, nanoseconds: 5 } });
    }
    await writeCabinetDocuments(firestore, writes);

    const expected = [...writes]
      .filter(([path, data]) => path.startsWith('bookings/') && !data.archival && !data.dataScope)
      .map(([, data]) => data as unknown as Booking)
      .filter((booking) =>
        isLessonBookingHot({
          lifecycleStatus: booking.lifecycle.status,
          endsAt: booking.occurrence.interval.endsAt,
          now,
        })
      )
      .sort(
        (left, right) =>
          right.updatedAt.seconds - left.updatedAt.seconds ||
          right.updatedAt.nanoseconds - left.updatedAt.nanoseconds ||
          (left.bookingId < right.bookingId ? -1 : 1)
      )
      .map((booking) => booking.bookingId);
    expect(expected).toHaveLength(28);
    for (const pageSize of [7, 25]) {
      expect((await drain('admin_hot', pageSize)).map((item) => item.bookingId)).toEqual(expected);
    }
  }, 60_000);

  it('opens the admin with the same reads for 25 and for 300 finished lessons', async () => {
    const aggregatePrototype = Object.getPrototypeOf(firestore.collection('bookings').count()) as {
      get: () => Promise<unknown>;
    };
    const originalGet = aggregatePrototype.get;
    let counts = 0;
    aggregatePrototype.get = function get(this: unknown) {
      counts += 1;
      return originalGet.call(this as never);
    };
    try {
      const opened = [];
      for (const lessons of [25, 300]) {
        await clearCabinetDocuments(firestore);
        await writeCabinetDocuments(firestore, cabinetDocuments({ lessons, upcomingLessons: 10 }));
        counts = 0;
        const { requests, documents, result } = await recordCabinetRequests(
          firestore,
          0,
          async () => ({ totals: await serverTotals(), current: await drain('admin_hot') })
        );
        expect(result.totals).toEqual({ completed: lessons, noShow: 0 });
        expect(result.current).toHaveLength(10);
        opened.push({ requests, counts, documents });
      }
      expect(opened[1]).toEqual(opened[0]);
    } finally {
      aggregatePrototype.get = originalGet;
    }
  }, 120_000);
});
