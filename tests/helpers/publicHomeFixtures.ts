import type { PublicHome } from '@ski-academy/shared-domain';

const HOUR = 3_600;

type Course = PublicHome['courses'][number];
type Instructor = PublicHome['instructors'][number];

export function publicHomeCourse(id: string, overrides: Partial<Course> = {}): Course {
  const start = Math.floor(Date.now() / 1_000) + 30 * 24 * HOUR;
  const startAt = { seconds: start, nanoseconds: 0 };
  return {
    courseId: id,
    courseRevision: 1,
    title: `Course ${id}`,
    shortDescription: 'Short text',
    duration: '2 days',
    dates: '1-2 February',
    bgImageUrl: 'https://storage.yandexcloud.net/carve/bg.jpg',
    priceKzt: 25_000,
    totalSeats: 8,
    availableSeats: 4,
    startAt,
    finalCourseDayEndsAt: { seconds: start + 26 * HOUR, nanoseconds: 0 },
    courseDayCount: 2,
    firstDay: {
      interval: { startsAt: startAt, endsAt: { seconds: start + 2 * HOUR, nanoseconds: 0 } },
      timeZone: 'Asia/Almaty',
    },
    lastDayTimeZone: 'Asia/Almaty',
    ...overrides,
  } as Course;
}

export function publicHomeInstructor(id: string, overrides: Partial<Instructor> = {}): Instructor {
  return {
    instructorId: id,
    name: `Instructor ${id}`,
    specialty: 'ski',
    languages: ['ru'],
    pricePerHourKzt: 25_000,
    isAvailable: true,
    rating: 4.5,
    reviewsCount: 2,
    ratingCounts: [0, 0, 0, 1, 1],
    ...overrides,
  } as Instructor;
}

export function publicHome(overrides: Partial<PublicHome> = {}): PublicHome {
  return {
    schemaVersion: 1,
    revision: 1,
    updatedAt: { seconds: 1_800_000_000, nanoseconds: 0 },
    courses: [publicHomeCourse('course_live')],
    instructors: [publicHomeInstructor('ins_live')],
    ...overrides,
  };
}
