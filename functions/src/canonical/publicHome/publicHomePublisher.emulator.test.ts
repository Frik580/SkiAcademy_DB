import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_HOME_PATH,
  PUBLIC_HOME_STATE_PATH,
  publicHomeCourseDetailsPath,
} from '@ski-academy/shared-domain';
import { publicHomeFixtures } from './publicHomeEmulatorFixtures';
import { handlePublicHomeSourceEvent, reconcilePublicHome } from './publicHomeEvents';
import { buildPublicHomeCandidate } from './publicHomeProjection';
import {
  createPublicHomeRebuildQueue,
  publishPublicHomeCandidate,
  readPublicHomeState,
  rebuildPublicHome,
  setPublicHomeEnabled,
} from './publicHomePublisher';

const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let app: App;
let db: Firestore;
let fx: ReturnType<typeof publicHomeFixtures>;
const rebuild = (verify = false) => rebuildPublicHome(db, 'courses', { verify });
const seats = (availableSeats: number) => ({ capacity: { totalSeats: 64, availableSeats } });

/** I1–I6, I8, I9, I11 of docs/performance/ca-perf-01-security-review.md */
describe.skipIf(!emulator)('public home publisher', () => {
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

  it('does not change the revision for a repeated or covered event (I1)', async () => {
    await fx.seedCourse('course_a');
    await fx.deliver('courses/course_a');
    const first = await db.doc(PUBLIC_HOME_PATH).get();
    await fx.deliver('courses/course_a');
    expect((await rebuild()).result).toBe('unchanged');
    const second = await db.doc(PUBLIC_HOME_PATH).get();
    expect(second.updateTime!.isEqual(first.updateTime!)).toBe(true);
    expect(second.get('revision')).toBe(1);
    expect(vi.mocked(console.log).mock.calls.map(([line]) => JSON.parse(line).result)).toEqual([
      'published',
      'covered',
    ]);
  });

  it('never lets an older build overwrite a newer one (I2, I3)', async () => {
    await fx.seedCourse('course_a');
    const older = await buildPublicHomeCandidate(db);
    await db.doc('courses/course_a').update({ price: 99_000 });
    const newer = await buildPublicHomeCandidate(db);
    await publishPublicHomeCandidate(db, newer, { verify: false });
    expect(await publishPublicHomeCandidate(db, older, { verify: true })).toMatchObject({
      result: 'superseded',
      changedDocuments: 0,
    });
    expect((await fx.home())!.courses[0]!.priceKzt).toBe(99_000);
  });

  it('writes only the documents that changed', async () => {
    await fx.seedCourse('course_a');
    await fx.seedCourse('course_b');
    await rebuild();
    await db.doc('course_catalog_content/course_a').update({ detailedDescription: 'Новое' });
    // The card did not change: a guest with an open page gets no new snapshot.
    expect(await rebuild()).toMatchObject({ changedDocuments: 1, revision: 2 });
    expect((await fx.home())!.revision).toBe(1);
    expect(await fx.details('course_a')).toMatchObject({
      detailedDescription: 'Новое',
      revision: 2,
    });
    expect(await fx.details('course_b')).toMatchObject({ revision: 1 });
  });

  it('ends with current data after a burst of 50 events (I4)', async () => {
    await fx.seedCourse('course_a', { course: seats(64) });
    let builds = 0;
    const enqueue = createPublicHomeRebuildQueue((source) => {
      builds += 1;
      return rebuildPublicHome(db, source, { verify: false });
    });
    await Promise.all(
      Array.from({ length: 50 }, async (_, index) => {
        await db.doc('courses/course_a').update(seats(63 - (index % 7)));
        await enqueue('courses');
      })
    );
    const current = (await db.doc('courses/course_a').get()).get('capacity.availableSeats');
    expect((await fx.home())!.courses[0]!.availableSeats).toBe(current);
    expect(builds).toBeLessThan(50);
  });

  it('converges when several instances publish at the same time', async () => {
    await fx.seedCourse('course_a');
    await Promise.all(
      Array.from({ length: 6 }, async (_, index) => {
        await db.doc('courses/course_a').update({ price: 1_000 + index });
        await rebuild();
      })
    );
    const price = (await db.doc('courses/course_a').get()).get('price');
    expect((await fx.home())!.courses[0]!.priceKzt).toBe(price);
  });

  it('retries a failed fresh event and leaves an old one to the reconciliation (I5)', async () => {
    await fx.seedCourse('course_a');
    const failing = new Proxy(db, {
      get(target, key) {
        if (key === 'runTransaction') return () => Promise.reject(new Error('unavailable'));
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const data = {
      before: { data: () => undefined } as never,
      after: await db.doc('courses/course_a').get(),
    };
    const at = (ageMs: number) => new Date(Date.now() - ageMs).toISOString();
    await expect(
      handlePublicHomeSourceEvent(failing, 'courses', { data, time: at(0) })
    ).rejects.toThrow('unavailable');
    await handlePublicHomeSourceEvent(failing, 'courses', { data, time: at(3_600_000) });
    expect(await fx.home()).toBeUndefined();
    await fx.deliver('courses/course_a');
    expect(await fx.courseIds()).toEqual(['course_a']);
  });

  it('does not make canonical transactions retry (I6)', async () => {
    await fx.seedCourse('course_a', { course: seats(64) });
    let attempts = 0;
    let running = true;
    const builder = (async () => {
      while (running) await rebuild();
    })();
    for (let index = 0; index < 20; index += 1) {
      await db.runTransaction(async (tx) => {
        attempts += 1;
        const ref = db.doc('courses/course_a');
        const available = (await tx.get(ref)).get('capacity.availableSeats') as number;
        tx.update(ref, { 'capacity.availableSeats': available - 1 });
      });
    }
    running = false;
    await builder;
    expect(attempts).toBe(20);
    await rebuild();
    expect((await fx.home())!.courses[0]!.availableSeats).toBe(44);
  });

  it('repairs lost events, edited and orphaned documents by reconciliation (I8)', async () => {
    await fx.seedCourse('course_a');
    await fx.seedCourse('course_b');
    await rebuild();
    await db.doc('course_catalog_content/course_b').update({ isHidden: true });
    await db.doc(publicHomeCourseDetailsPath('course_a')).update({ description: 'tampered' });
    await db.doc(publicHomeCourseDetailsPath('course_orphan')).set({ description: 'left over' });
    await reconcilePublicHome(db);
    expect(await fx.courseIds()).toEqual(['course_a']);
    expect(await fx.details('course_b')).toBeUndefined();
    expect(await fx.details('course_orphan')).toBeUndefined();
    expect(await fx.details('course_a')).toMatchObject({ description: 'Полное описание' });
  });

  it('rebuilds after a lost state or a deleted home with a growing revision', async () => {
    await fx.seedCourse('course_a');
    await rebuild();
    await db.doc(PUBLIC_HOME_STATE_PATH).delete();
    await db.doc('courses/course_a').update({ price: 1 });
    expect(await rebuild()).toMatchObject({ result: 'published', revision: 2 });
    await db.doc(PUBLIC_HOME_PATH).delete();
    expect(await rebuild()).toMatchObject({ result: 'published', revision: 3 });
    expect((await fx.home())!.revision).toBe(3);
  });

  it('withdraws every public document when disabled and stays off (I11)', async () => {
    await fx.seedCourse('course_a');
    await fx.seedCourse('course_b');
    const slow = await buildPublicHomeCandidate(db);
    await rebuild();
    expect(await setPublicHomeEnabled(db, false)).toEqual({ deletedDocuments: 3 });
    const nothingPublic = async () => {
      expect(await fx.home()).toBeUndefined();
      expect(await fx.details('course_a')).toBeUndefined();
      expect(await fx.details('course_b')).toBeUndefined();
    };
    await nothingPublic();

    await db.doc('courses/course_a').update({ price: 5 });
    await fx.deliver('courses/course_a');
    await reconcilePublicHome(db);
    await publishPublicHomeCandidate(db, slow, { verify: false });
    await nothingPublic();
    expect((await readPublicHomeState(db))!.enabled).toBe(false);

    // The same event after the switch is not mistaken for an already covered one.
    await setPublicHomeEnabled(db, true);
    await fx.deliver('courses/course_a');
    expect(await fx.home()).toMatchObject({ courses: [{ priceKzt: 5 }, {}] });
    expect((await fx.home())!.revision).toBeGreaterThan(1);
    expect(await fx.details('course_b')).toBeDefined();
  });

  it('honours the stop switch when the state document is damaged', async () => {
    await fx.seedCourse('course_a');
    await db.doc(PUBLIC_HOME_STATE_PATH).set({ enabled: false, unexpected: true });
    await rebuild(true);
    expect(await fx.home()).toBeUndefined();
  });

  it('withdraws the projection instead of publishing a partial catalog (I9)', async () => {
    const id = (index: number) => `course_${String(index).padStart(2, '0')}`;
    await fx.seedCourse(id(0));
    await rebuild();
    // Multibyte text: a character count alone would stay under the limit.
    const content = { description: 'Ж'.repeat(9_900), shortDescription: '' };
    await Promise.all(
      Array.from({ length: 24 }, (_, index) => fx.seedCourse(id(index), { content }))
    );
    const report = await rebuild();
    expect(report).toMatchObject({ result: 'withdrawn', limit: 'home_size' });
    expect(report.homeBytes).toBeGreaterThan(400 * 1024);
    expect(await fx.home()).toBeUndefined();
    expect(await fx.details(id(0))).toBeUndefined();

    // Back under the limit the projection returns by itself.
    await Promise.all(
      Array.from({ length: 23 }, (_, index) =>
        db.doc(`courses/${id(index + 1)}`).update({ lifecycle: 'archived' })
      )
    );
    expect(await rebuild()).toMatchObject({ result: 'published', courses: 1 });
  });

  it('withdraws above the instructor count limit', async () => {
    await Promise.all(Array.from({ length: 65 }, (_, index) => fx.seedInstructor(`ins_${index}`)));
    expect(await rebuild()).toMatchObject({ result: 'withdrawn', limit: 'instructor_count' });
  });

  it('publishes the card but not the details of an oversized course', async () => {
    await fx.seedCourse('course_big', {
      content: { program: [{ day: '1', title: 'Большой день', desc: 'Ж'.repeat(80_000) }] },
    });
    const report = await rebuild();
    expect(report.excluded).toMatchObject({ details_too_large: 1 });
    expect(await fx.courseIds()).toEqual(['course_big']);
    expect(await fx.details('course_big')).toBeUndefined();
  });
});
