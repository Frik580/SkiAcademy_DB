import {
  compareCanonicalTimestamps,
  timestampFromDate,
} from '@ski-academy/shared-domain/canonical/primitives';
import type {
  CourseCatalogReadModel,
  InstructorRatingSummaryReadModel,
  PublicHome,
  PublicHomeCourse,
  PublicHomeCourseDetails,
} from '@ski-academy/shared-domain';
import type { Course, Instructor } from '../../types';
import { toBookingCatalogueInstructor } from '../bookings/sync/bookingInstructorCatalogue';
import { DEFAULT_COURSE_IMAGE } from '../courses/courseDisplay';

/**
 * The same read model the public catalogue callable returns, so cards, dates and
 * the enrollment button keep one implementation. Eligibility depends on time and
 * is therefore derived here and not stored in the projection.
 */
export function toCatalogRecord(
  course: PublicHomeCourse,
  updatedAt: PublicHome['updatedAt'],
  now: Date
): CourseCatalogReadModel {
  const started = compareCanonicalTimestamps(timestampFromDate(now), course.startAt) >= 0;
  const isFull = course.availableSeats <= 0;
  const day = (dayOrder: number, timeZone: string) => ({
    courseDayId: `${course.courseId}_day_${dayOrder}`,
    dayOrder,
    interval: course.firstDay.interval,
    timeZone,
    revision: course.courseRevision,
  });
  return {
    courseId: course.courseId,
    revision: course.courseRevision,
    title: course.title,
    price: course.priceKzt,
    capacity: {
      totalSeats: course.totalSeats,
      availableSeats: course.availableSeats,
      isCapacityFrozen: started,
      isEnrollmentEligible: !started && !isFull,
      isFull,
    },
    scheduleSummary: {
      startAt: course.startAt,
      finalCourseDayEndsAt: course.finalCourseDayEndsAt,
      courseDayCount: course.courseDayCount,
    },
    // Cards read the hours of the first day and the time zones of both ends only.
    courseSchedule: {
      courseId: course.courseId,
      courseScheduleRevision: course.courseRevision,
      courseDayCount: course.courseDayCount,
      startAt: course.startAt,
      finalCourseDayEndsAt: course.finalCourseDayEndsAt,
      courseDays: [
        day(1, course.firstDay.timeZone),
        ...(course.courseDayCount > 1 ? [day(course.courseDayCount, course.lastDayTimeZone)] : []),
      ],
    } as CourseCatalogReadModel['courseSchedule'],
    updatedAt,
    presentation: {
      duration: course.duration,
      dates: course.dates,
      description: course.description ?? course.shortDescription ?? '',
      bgImageUrl: course.bgImageUrl ?? DEFAULT_COURSE_IMAGE,
      titleRu: course.titleRu,
      shortDescription: course.shortDescription,
      shortDescriptionRu: course.shortDescriptionRu,
      level: course.level,
      levelLabel: course.levelLabel,
      discipline: course.discipline,
      badge: course.badge,
      badgeRu: course.badgeRu,
      order: course.order,
    },
  };
}

export function toInstructors(home: PublicHome): Instructor[] {
  return home.instructors.map(({ pricePerHourKzt, rating, reviewsCount, ratingCounts, ...item }) =>
    toBookingCatalogueInstructor({
      ...item,
      ...(pricePerHourKzt === undefined ? {} : { pricePerHourKZT: pricePerHourKzt }),
    })
  );
}

export function toRatingSummaries(
  home: PublicHome
): Record<string, InstructorRatingSummaryReadModel> {
  return Object.fromEntries(
    home.instructors.flatMap((item) =>
      item.ratingCounts
        ? [
            [
              item.instructorId,
              {
                instructorId: item.instructorId,
                rating: item.rating,
                reviewsCount: item.reviewsCount,
                ratingCounts: item.ratingCounts,
                revision: home.revision as InstructorRatingSummaryReadModel['revision'],
                updatedAt: home.updatedAt,
              },
            ],
          ]
        : []
    )
  );
}

export type PublicCourseDetails = Pick<
  Course,
  | 'description'
  | 'detailedDescription'
  | 'detailedDescriptionRu'
  | 'benefits'
  | 'benefitsRu'
  | 'program'
  | 'programRu'
  | 'faq'
  | 'faqRu'
  | 'galleryPhotos'
  | 'videoUrl'
>;

export function toCourseDetails(
  source:
    Omit<PublicHomeCourseDetails, 'days'> | NonNullable<CourseCatalogReadModel['presentation']>
): PublicCourseDetails {
  return {
    description: source.description,
    detailedDescription: source.detailedDescription,
    detailedDescriptionRu: source.detailedDescriptionRu,
    benefits: source.benefits,
    benefitsRu: source.benefitsRu,
    program: source.program,
    programRu: source.programRu,
    faq: source.faq,
    faqRu: source.faqRu,
    galleryPhotos: source.galleryPhotos,
    videoUrl: source.videoUrl,
  };
}
