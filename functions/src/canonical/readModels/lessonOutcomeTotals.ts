import type { Firestore, Query } from 'firebase-admin/firestore';
import type {
  BookingLifecycleStatus,
  LessonBookingOutcomeTotals,
} from '@ski-academy/shared-domain';
import { parseInstructorCatalog } from '../bookings/bookingStore';
import { parseIfLive } from './readModelScope';

/**
 * Firestore repeats every other filter for each `in` value and accepts at most 100 filters
 * and sort orders in all: 24 Instructors x 4 filters, and one sort order of its own.
 */
const INSTRUCTORS_PER_QUERY = 24;

/**
 * Instructors whose lessons the Admin lists can show. The list drops a lesson when the
 * catalog entry of its Instructor is missing or unreadable, so the totals drop it too.
 * Not capped: a silent limit would lower the totals. The size is the school staff.
 */
async function loadListedInstructorIds(firestore: Firestore): Promise<string[]> {
  const snapshot = await firestore
    .collection('instructors')
    .select('id', 'name', 'pricePerHour', 'pricePerHourKZT', 'dataScope', 'testSessionId')
    .get();
  return snapshot.docs
    .filter((document) =>
      parseIfLive(document.data(), (data) => parseInstructorCatalog(document.id, data))
    )
    .map((document) => document.id);
}

async function countOf(query: Query): Promise<number> {
  return (await query.count().get()).data().count;
}

/**
 * LIVE lessons that are not archived. Older LIVE documents have no `dataScope` and most
 * have no `archival`, so a positive filter would lose them: the excluded rows are subtracted.
 */
async function countListedLessons(
  firestore: Firestore,
  status: BookingLifecycleStatus,
  instructorIds: readonly string[]
): Promise<number> {
  const lessons = firestore
    .collection('bookings')
    .where('lifecycle.status', '==', status)
    .where('occurrence.instructorId', 'in', [...instructorIds]);
  const test = lessons.where('dataScope', '==', 'test');
  const [all, testOnly, archived, archivedTest] = await Promise.all([
    countOf(lessons),
    countOf(test),
    countOf(lessons.where('archival.isDeleted', '==', true)),
    countOf(test.where('archival.isDeleted', '==', true)),
  ]);
  return all - testOnly - archived + archivedTest;
}

/**
 * Lifetime lesson totals of the Admin Operations surface, counted by Firestore over the
 * canonical Bookings. No lesson document is read and nothing is stored.
 */
export async function countLessonOutcomeTotals(
  firestore: Firestore
): Promise<LessonBookingOutcomeTotals> {
  const instructorIds = await loadListedInstructorIds(firestore);
  const groups: string[][] = [];
  for (let index = 0; index < instructorIds.length; index += INSTRUCTORS_PER_QUERY) {
    groups.push(instructorIds.slice(index, index + INSTRUCTORS_PER_QUERY));
  }
  const total = async (status: BookingLifecycleStatus) =>
    (await Promise.all(groups.map((group) => countListedLessons(firestore, status, group)))).reduce(
      (sum, count) => sum + count,
      0
    );
  const [completed, noShow] = await Promise.all([total('completed'), total('no_show')]);
  return { completed, noShow };
}
