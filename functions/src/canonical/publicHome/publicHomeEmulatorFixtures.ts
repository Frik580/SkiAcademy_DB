/** Emulator-only sources for the public home tests. */
import {
  InstructorRatingSummarySchema,
  PUBLIC_HOME_PATH,
  PublicHomeSchema,
  publicHomeCourseDetailsPath,
  type PublicHome,
} from '@ski-academy/shared-domain';
import { canonicalCourseDeliveryFixtures } from '@ski-academy/shared-domain/testing';
import type { Firestore } from 'firebase-admin/firestore';
import { handlePublicHomeSourceEvent } from './publicHomeEvents';

export const TEST_SCOPE = { dataScope: 'test', testSessionId: 'test_public_home_session_01' };

const contentFields = {
  duration: '2 дня',
  description: 'Полное описание',
  shortDescription: 'Кратко',
  dates: '1–2 февраля',
  bgImageUrl: 'https://storage.yandexcloud.net/carve/bg.jpg',
  detailedDescription: 'Подробная программа',
  benefits: ['Маленькая группа'],
  program: [{ day: '1', title: 'Стойка', desc: 'Баланс' }],
  faq: [{ q: 'Что взять?', a: 'Шлем' }],
  galleryPhotos: ['https://storage.yandexcloud.net/carve/1.jpg'],
};

type Fields = Record<string, unknown>;

export function publicHomeFixtures(db: Firestore) {
  return {
    async seedCourse(
      courseId: string,
      options: { course?: Fields; content?: Fields | null; days?: number; scope?: Fields } = {}
    ) {
      const { course, courseDays } = canonicalCourseDeliveryFixtures;
      const batch = db.batch();
      batch.set(db.doc(`courses/${courseId}`), {
        ...course,
        courseId,
        ...options.scope,
        ...options.course,
      });
      courseDays.slice(0, options.days ?? 2).forEach((day, index) =>
        batch.set(db.doc(`courses/${courseId}/days/${courseId}_day_${index}`), {
          ...day,
          courseId,
          courseDayId: `${courseId}_day_${index}`,
          ...options.scope,
        })
      );
      if (options.content !== null) {
        batch.set(db.doc(`course_catalog_content/${courseId}`), {
          courseId,
          ...contentFields,
          ...options.scope,
          ...options.content,
        });
      }
      await batch.commit();
    },
    seedInstructor: (id: string, fields: Fields = {}) =>
      db.doc(`instructors/${id}`).set({
        name: `Instructor ${id}`,
        specialty: 'ski',
        languages: ['Русский'],
        pricePerHourKZT: 25_000,
        isAvailable: true,
        phoneNumber: '+7 700 000 00 00',
        publicPhoneNumber: '+7 701 111 22 33',
        ...fields,
      }),
    seedRating: (instructorId: string, scope: Fields = {}) => {
      const { createdAt, updatedAt, audit } = canonicalCourseDeliveryFixtures.course;
      return db.doc(`instructor_rating_summaries/${instructorId}`).set(
        InstructorRatingSummarySchema.parse({
          instructorId,
          rating: 4.5,
          ratingSum: 9,
          ratingCounts: [0, 0, 0, 1, 1],
          reviewsCount: 2,
          revision: 2,
          createdAt,
          updatedAt,
          audit,
          ...scope,
        })
      );
    },
    async home(): Promise<PublicHome | undefined> {
      const snapshot = await db.doc(PUBLIC_HOME_PATH).get();
      return snapshot.exists ? PublicHomeSchema.parse(snapshot.data()) : undefined;
    },
    async courseIds(): Promise<string[] | undefined> {
      const snapshot = await db.doc(PUBLIC_HOME_PATH).get();
      return snapshot.exists
        ? PublicHomeSchema.parse(snapshot.data()).courses.map((course) => course.courseId)
        : undefined;
    },
    async details(courseId: string): Promise<Fields | undefined> {
      return (await db.doc(publicHomeCourseDetailsPath(courseId)).get()).data();
    },
    /** Delivers the event Eventarc would create for the current document state. */
    async deliver(path: string, before?: Fields, time = new Date()) {
      await handlePublicHomeSourceEvent(db, 'courses', {
        time: time.toISOString(),
        data: { before: { data: () => before } as never, after: await db.doc(path).get() },
      });
    },
    async clear() {
      await Promise.all(
        [
          'courses',
          'course_catalog_content',
          'instructors',
          'instructor_rating_summaries',
          'public_read_models',
          'public_read_model_state',
        ].map((path) => db.recursiveDelete(db.collection(path)))
      );
    },
  };
}
