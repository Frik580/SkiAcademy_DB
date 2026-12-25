import { db, deleteDoc, doc, getDoc, setDoc, updateDoc } from '../../infrastructure/firebase';
import { stripUndefinedFields } from '../../domain/course';
import { Course, Booking } from '../../types';
import { createNotificationForUser } from '../../domain/notifications';
import { isCanonicalCourseProtectedFromLegacyAdminWrites } from '@ski-academy/shared-domain/canonical/courseProvisioningManifest';

export class CanonicalCourseAdminWriteBlockedError extends Error {
  readonly courseId: string;
  readonly operation: 'create' | 'update' | 'delete';

  constructor(courseId: string, operation: 'create' | 'update' | 'delete') {
    super(`Canonical course ${courseId} cannot be ${operation}d via legacy admin writes`);
    this.name = 'CanonicalCourseAdminWriteBlockedError';
    this.courseId = courseId;
    this.operation = operation;
  }
}

async function assertLegacyAdminCourseWriteAllowed(
  courseId: string,
  operation: 'create' | 'update' | 'delete'
): Promise<void> {
  const existing = await getDoc(doc(db, 'courses', courseId));
  if (
    existing.exists() &&
    isCanonicalCourseProtectedFromLegacyAdminWrites(existing.data() as Record<string, unknown>)
  ) {
    throw new CanonicalCourseAdminWriteBlockedError(courseId, operation);
  }
}

export async function addCourseService(course: Course): Promise<void> {
  await assertLegacyAdminCourseWriteAllowed(course.id, 'create');
  const { testSessionId: _testSessionId, ...liveCourse } = stripUndefinedFields(
    course as unknown as Record<string, unknown>
  );
  await setDoc(doc(db, 'courses', course.id), { ...liveCourse, dataScope: 'live' });
}

export async function updateCourseService(course: Course): Promise<void> {
  const courseRef = doc(db, 'courses', course.id);
  await assertLegacyAdminCourseWriteAllowed(course.id, 'update');
  await updateDoc(courseRef, course as unknown as Record<string, unknown>);
}

export async function deleteCourseService(courseId: string): Promise<void> {
  await assertLegacyAdminCourseWriteAllowed(courseId, 'delete');
  await deleteDoc(doc(db, 'courses', courseId));
}

export async function notifyCourseModifiedService(
  course: Course,
  oldCourse: Course | undefined,
  courseBookings: Booking[]
): Promise<void> {
  // The stored text is bilingual: both dictionaries load only when a course is modified.
  const { buildNotification, translateKey } =
    await import('../../domain/notifications/bilingualNotification');
  const buildCourseModifiedMessage = (lang: 'en' | 'ru') => {
    let changeDetails = '';
    if (oldCourse?.title !== course.title) {
      changeDetails += `${translateKey('courseModifiedTitleLine', lang)} "${course.title}".\n`;
    }
    if (oldCourse?.dates !== course.dates) {
      changeDetails += `${translateKey('courseModifiedDatesLine', lang)} ${course.dates}.\n`;
    }
    return `${translateKey('courseModifiedHeader', lang)} "${course.title}":\n${changeDetails || translateKey('courseModifiedDefault', lang)}`;
  };

  for (const booking of courseBookings) {
    await createNotificationForUser(
      booking.userId,
      buildNotification('courseModified', buildCourseModifiedMessage),
      'warning'
    );
  }
}
