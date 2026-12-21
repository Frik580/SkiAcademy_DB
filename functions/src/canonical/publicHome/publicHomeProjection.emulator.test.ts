import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicHomeCourseDetailsSchema } from '@ski-academy/shared-domain';
import { queryBookingInstructorCatalogueReadModels } from '../readModels/bookingInstructorCatalogueReadModels';
import { queryCourseCatalogReadModels } from '../readModels/courseCatalogReadModels';
import { queryInstructorReviewReadModels } from '../readModels/instructorReviewReadModels';
import { TEST_SCOPE, publicHomeFixtures } from './publicHomeEmulatorFixtures';
import { reconcilePublicHome } from './publicHomeEvents';
import { readPublicHomeState, rebuildPublicHome } from './publicHomePublisher';

const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let app: App;
let db: Firestore;
let fx: ReturnType<typeof publicHomeFixtures>;
const rebuild = () => rebuildPublicHome(db, 'courses', { verify: false });

/** S6–S11, I7, I10 of docs/performance/ca-perf-01-security-review.md */
describe.skipIf(!emulator)('public home publication boundary', () => {
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-ski-school-e2e' }, randomUUID());
    db = getFirestore(app);
    fx = publicHomeFixtures(db);
  });
  beforeEach(async () => {
    vi.spyOn(console, 'log')
      .mockReset()
      .mockImplementation(() => undefined);
    await fx.clear();
  });
  afterAll(() => deleteApp(app));

  it('publishes strict documents without any private source field (S6, S10)', async () => {
    await fx.seedCourse('course_public', {
      content: {
        badge: 'data:image/png;base64,AAAA',
        bgImageUrl: 'https://firebasestorage.googleapis.com/v0/b/b/o/test-actors%2Fa.jpg?alt=media',
        galleryPhotos: [
          'https://storage.yandexcloud.net/carve/1.jpg',
          'data:image/png;base64,AAAA',
        ],
      },
    });
    // An unknown field breaks the strict canonical schema, so the course is not public.
    await fx.seedCourse('course_unknown_field', { course: { guestPhone: '+7 700 000 00 00' } });
    await fx.seedInstructor('ins_public', {
      email: 'private@example.com',
      userId: 'account_private_01',
      adminNote: 'secret-note',
      avatarUrl: 'data:image/png;base64,AAAA',
      pricePerHour: 50,
      rating: 1,
    });
    await db.doc('users/account_private_01').set({
      phoneNumber: '+7 700 000 00 00',
      instructorId: 'ins_public',
    });
    await fx.seedRating('ins_public');

    const report = await rebuild();

    const published = (await fx.home())!;
    expect(published.courses.map((course) => course.courseId)).toEqual(['course_public']);
    expect(published.courses[0]).not.toHaveProperty('badge');
    expect(published.courses[0]).not.toHaveProperty('bgImageUrl');
    expect(published.instructors).toEqual([
      {
        instructorId: 'ins_public',
        name: 'Instructor ins_public',
        specialty: 'ski',
        languages: ['ru'],
        pricePerHourKzt: 25_000,
        publicPhoneNumber: '+7 701 111 22 33',
        isAvailable: true,
        rating: 4.5,
        reviewsCount: 2,
        ratingCounts: [0, 0, 0, 1, 1],
      },
    ]);
    const body = await fx.details('course_public');
    expect(PublicHomeCourseDetailsSchema.parse(body).galleryPhotos).toHaveLength(1);
    const wire = JSON.stringify([published, body]);
    for (const forbidden of [
      '+7 700 000 00 00',
      'private@example.com',
      'secret-note',
      'account_private_01',
      'audit',
      'createdByCommandId',
      'instructorRosterIds',
      'testSessionId',
      'dataScope',
      'data:image',
      'test-actors',
    ])
      expect(wire).not.toContain(forbidden);
    expect(report).toMatchObject({ result: 'published', revision: 1, changedDocuments: 2 });
    expect(report.excluded).toEqual({ not_public: 1, media_dropped: 2 });
  });

  it('follows the published phone and never the private one', async () => {
    await fx.seedInstructor('ins_a', { publicPhoneNumber: '' });
    await rebuild();
    const published = async () => (await fx.home())!.instructors[0]!;
    expect(await published()).not.toHaveProperty('publicPhoneNumber');
    expect(JSON.stringify(await fx.home())).not.toContain('700 000');

    await db.doc('instructors/ins_a').update({ publicPhoneNumber: '+7 702 222 33 44' });
    await rebuild();
    expect((await published()).publicPhoneNumber).toBe('+7 702 222 33 44');

    await db.doc('instructors/ins_a').update({ phoneNumber: '+7 700 999 99 99' });
    expect((await rebuild()).result).toBe('unchanged');

    await db.doc('instructors/ins_a').update({ publicPhoneNumber: '' });
    await rebuild();
    expect(await published()).not.toHaveProperty('publicPhoneNumber');
  });

  it('omits TEST data and removes a course that moves from LIVE to TEST (S7, S8)', async () => {
    await fx.seedCourse('course_live');
    await fx.seedCourse('course_test', { scope: TEST_SCOPE });
    await fx.seedInstructor('ins_live');
    await fx.seedInstructor('ins_test', TEST_SCOPE);
    await fx.seedRating('ins_live', TEST_SCOPE);
    await rebuild();
    expect(await fx.courseIds()).toEqual(['course_live']);
    expect((await fx.home())!.instructors).toMatchObject([
      { instructorId: 'ins_live', rating: null, reviewsCount: 0 },
    ]);

    const before = (await db.doc('courses/course_live').get()).data();
    await db.doc('courses/course_live').update(TEST_SCOPE);
    await fx.deliver('courses/course_live', before);
    expect(await fx.courseIds()).toEqual([]);
    expect(await fx.details('course_live')).toBeUndefined();
  });

  it('removes a deleted course', async () => {
    await fx.seedCourse('course_live');
    await rebuild();
    const before = (await db.doc('courses/course_live').get()).data();
    await db.doc('courses/course_live').delete();
    await fx.deliver('courses/course_live', before);
    expect(await fx.courseIds()).toEqual([]);
    expect(await fx.details('course_live')).toBeUndefined();
  });

  it('ignores writes that never were LIVE', async () => {
    await fx.seedCourse('course_test', { scope: TEST_SCOPE });
    await fx.deliver('courses/course_test', TEST_SCOPE);
    expect(await readPublicHomeState(db)).toBeUndefined();
  });

  it.each([
    ['hidden', { content: { isHidden: true } }],
    ['archived', { course: { lifecycle: 'archived' } }],
    ['without content', { content: null }],
    ['with an incomplete schedule', { days: 1 }],
  ])('removes a course that became %s together with its details (S9)', async (_name, change) => {
    await fx.seedCourse('course_keep');
    await fx.seedCourse('course_gone');
    await rebuild();
    expect(await fx.details('course_gone')).toBeDefined();
    await db.recursiveDelete(db.doc('courses/course_gone'));
    await db.doc('course_catalog_content/course_gone').delete();
    await fx.seedCourse('course_gone', change);
    await rebuild();
    expect(await fx.courseIds()).toEqual(['course_keep']);
    expect(await fx.details('course_gone')).toBeUndefined();
    expect(await fx.details('course_keep')).toBeDefined();
  });

  it('matches the public callables on courses, prices, seats and ratings (I10)', async () => {
    await fx.seedCourse('course_a', {
      course: { capacity: { totalSeats: 8, availableSeats: 0 } },
    });
    await fx.seedCourse('course_b', { scope: { dataScope: 'live' } });
    await fx.seedCourse('course_hidden', { content: { isHidden: true } });
    await fx.seedCourse('course_test', { scope: TEST_SCOPE });
    await fx.seedInstructor('ins_a');
    await fx.seedInstructor('ins_b', { isAvailable: false });
    await fx.seedInstructor('ins_test', TEST_SCOPE);
    await fx.seedInstructor('ins_without_price', { pricePerHourKZT: null });
    await fx.seedRating('ins_a');
    await rebuild();
    const published = (await fx.home())!;

    const catalog = await queryCourseCatalogReadModels(
      db,
      { scope: 'public', page: {} },
      { pageSecret: 'emulator-secret-emulator-secret-32' }
    );
    expect(catalog.items).toHaveLength(2);
    expect(
      published.courses.map((course) => ({
        id: course.courseId,
        revision: course.courseRevision,
        title: course.title,
        price: course.priceKzt,
        seats: [course.totalSeats, course.availableSeats],
        startAt: course.startAt,
        endsAt: course.finalCourseDayEndsAt,
        days: course.courseDayCount,
        firstDay: course.firstDay,
        shortDescription: course.shortDescription,
      }))
    ).toEqual(
      catalog.items.map((item) => ({
        id: item.courseId,
        revision: item.revision,
        title: item.title,
        price: item.price,
        seats: [item.capacity.totalSeats, item.capacity.availableSeats],
        startAt: item.scheduleSummary.startAt,
        endsAt: item.scheduleSummary.finalCourseDayEndsAt,
        days: item.scheduleSummary.courseDayCount,
        firstDay: {
          interval: item.courseSchedule.courseDays[0]!.interval,
          timeZone: item.courseSchedule.courseDays[0]!.timeZone,
        },
        shortDescription: item.presentation!.shortDescription,
      }))
    );
    const catalogue = await queryBookingInstructorCatalogueReadModels(db);
    expect(published.instructors.map((item) => item.instructorId).sort()).toEqual(
      catalogue.items.map((item) => item.instructorId).sort()
    );
    const ratings = await queryInstructorReviewReadModels(db, {
      scope: 'public_summaries',
      instructorIds: published.instructors.map((item) => item.instructorId),
    });
    expect(ratings).toMatchObject({
      summaries: [{ instructorId: 'ins_a', rating: 4.5, reviewsCount: 2 }],
    });
    expect(published.instructors[0]).toMatchObject({ rating: 4.5, reviewsCount: 2 });
  });

  it('keeps publishing when one source document is broken (I7)', async () => {
    await fx.seedCourse('course_ok');
    await db.doc('courses/course_broken').set({ courseId: 'course_broken', title: 5 });
    await fx.seedCourse('course_bad_content', { content: { benefits: 'not a list' } });
    await fx.seedInstructor('ins_ok');
    await fx.seedInstructor('ins_broken', { name: '' });
    const report = await rebuild();
    expect(await fx.courseIds()).toEqual(['course_ok']);
    expect((await fx.home())!.instructors).toHaveLength(1);
    expect(report.excluded).toEqual({ not_public: 2, no_public_content: 1 });
  });

  it('logs counts and codes without names, phones or identifiers', async () => {
    await fx.seedCourse('course_private_name');
    await fx.seedInstructor('ins_private');
    await fx.deliver('courses/course_private_name');
    await reconcilePublicHome(db);
    const lines = vi.mocked(console.log).mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      severity: 'INFO',
      job: 'publicHomeProjection',
      result: 'published',
      eventSource: 'courses',
      courses: 1,
      instructors: 1,
      changedDocuments: 2,
      revision: 1,
      lagMs: expect.any(Number),
      buildMs: expect.any(Number),
      homeBytes: expect.any(Number),
    });
    for (const line of lines)
      expect(line).not.toMatch(/\+7|Instructor|course_private_name|ins_private|Alpine/);
  });
});
