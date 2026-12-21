import { describe, expect, it } from 'vitest';
import {
  PublicHomeCourseDetailsSchema,
  PublicHomeCourseSchema,
  PublicHomeInstructorSchema,
  PublicHomeSchema,
  toPublicMediaUrl,
} from './publicHomeReadModel';

const STORAGE = 'https://firebasestorage.googleapis.com/v0/b/bucket/o/';

describe('public home contract', () => {
  // S11: a new public field must be a deliberate, reviewed change of this list.
  it('publishes exactly the reviewed fields', () => {
    expect(Object.keys(PublicHomeSchema.shape).sort()).toEqual([
      'courses',
      'instructors',
      'revision',
      'schemaVersion',
      'updatedAt',
    ]);
    expect(Object.keys(PublicHomeCourseSchema.shape).sort()).toEqual([
      'availableSeats',
      'badge',
      'badgeRu',
      'bgImageUrl',
      'courseDayCount',
      'courseId',
      'courseRevision',
      'dates',
      'description',
      'discipline',
      'duration',
      'finalCourseDayEndsAt',
      'firstDay',
      'lastDayTimeZone',
      'level',
      'levelLabel',
      'order',
      'priceKzt',
      'shortDescription',
      'shortDescriptionRu',
      'startAt',
      'title',
      'titleRu',
      'totalSeats',
    ]);
    expect(Object.keys(PublicHomeInstructorSchema.shape).sort()).toEqual([
      'avatarUrl',
      'bio',
      'bioEn',
      'bioRu',
      'experienceYears',
      'instructorId',
      'isAvailable',
      'languages',
      'name',
      'pricePerHourKzt',
      'publicPhoneNumber',
      'rating',
      'ratingCounts',
      'reviewsCount',
      'specialty',
    ]);
    expect(Object.keys(PublicHomeCourseDetailsSchema.shape).sort()).toEqual([
      'benefits',
      'benefitsRu',
      'courseId',
      'courseRevision',
      'days',
      'description',
      'detailedDescription',
      'detailedDescriptionRu',
      'faq',
      'faqRu',
      'galleryPhotos',
      'program',
      'programRu',
      'revision',
      'schemaVersion',
      'updatedAt',
      'videoUrl',
    ]);
  });

  it('rejects unknown fields, versions and duplicates', () => {
    const instructor = {
      instructorId: 'instructor_public_01',
      name: 'Ada',
      isAvailable: true,
      rating: null,
      reviewsCount: 0,
    };
    const home = {
      schemaVersion: 1,
      revision: 1,
      updatedAt: { seconds: 1, nanoseconds: 0 },
      courses: [],
      instructors: [instructor],
    };
    expect(PublicHomeSchema.safeParse(home).success).toBe(true);
    for (const broken of [
      { ...home, schemaVersion: 2 },
      { ...home, revision: 0 },
      { ...home, extra: true },
      { ...home, instructors: [{ ...instructor, email: 'a@example.com' }] },
      { ...home, instructors: [instructor, instructor] },
    ]) {
      expect(PublicHomeSchema.safeParse(broken).success).toBe(false);
    }
  });
});

describe('toPublicMediaUrl', () => {
  it.each([
    ['https://storage.yandexcloud.net/carve/ski.jpg', undefined],
    ['https://images.unsplash.com/photo-1?w=800&q=80', undefined],
    ['/images/course.jpg', undefined],
    [`${STORAGE}courses%2Fa%2Fbg.jpg?alt=media&v=1`, undefined],
    // Public paths need no download token, so it is not republished.
    [
      `${STORAGE}instructors%2Fa.jpg?alt=media&token=secret`,
      `${STORAGE}instructors%2Fa.jpg?alt=media`,
    ],
  ])('keeps %s', (value, expected) => {
    expect(toPublicMediaUrl(value)).toBe(expected ?? value);
  });

  it.each([
    undefined,
    '',
    'data:image/png;base64,AAAA',
    'blob:https://carve.academy/1',
    'http://example.com/a.jpg',
    'javascript:alert(1)',
    '//evil.example/a.jpg',
    '/\\evil.example/a.jpg',
    'https://user:pass@example.com/a.jpg',
    'https://storage.googleapis.com/b/a.jpg?X-Goog-Signature=abc',
    'https://example.com/a.jpg?access_token=abc',
    `${STORAGE}test-actors%2Fa%2Favatar.jpg?alt=media`,
    `${STORAGE}test-sessions%2Fs%2Fcourse-assets%2Fa.jpg?alt=media`,
    `${STORAGE}kaspi-qr%2Fa%2Fb?alt=media`,
    `${STORAGE}chat%2Fbooking%2Fa.jpg?alt=media&token=1`,
    `${STORAGE}users%2Fa%2Fpassport.jpg?alt=media&token=1`,
    `https://example.com/${'a'.repeat(2_000)}`,
  ])('drops %s', (value) => {
    expect(toPublicMediaUrl(value)).toBeUndefined();
  });
});
