import type { PublicHome } from '@ski-academy/shared-domain';

const HOUR = 3_600;
// Read once: two fixtures of one test are equal even when a second passes between them.
const COURSE_START = Math.floor(Date.now() / 1_000) + 30 * 24 * HOUR;

type Course = PublicHome['courses'][number];
type Instructor = PublicHome['instructors'][number];

export function publicHomeCourse(id: string, overrides: Partial<Course> = {}): Course {
  const startAt = { seconds: COURSE_START, nanoseconds: 0 };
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
    finalCourseDayEndsAt: { seconds: COURSE_START + 26 * HOUR, nanoseconds: 0 },
    courseDayCount: 2,
    firstDay: {
      interval: { startsAt: startAt, endsAt: { seconds: COURSE_START + 2 * HOUR, nanoseconds: 0 } },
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
