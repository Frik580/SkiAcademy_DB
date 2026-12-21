import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_SCOPE, publicHomeFixtures } from './publicHomeEmulatorFixtures';
import { planPublicHome, runPublicHomeOperator } from './publicHomeOperator';
import { readPublicHomeState } from './publicHomePublisher';

const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let app: App;
let db: Firestore;
let fx: ReturnType<typeof publicHomeFixtures>;

describe.skipIf(!emulator)('public home operator', () => {
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-ski-school-e2e' }, randomUUID());
    db = getFirestore(app);
    fx = publicHomeFixtures(db);
  });
  beforeEach(() => fx.clear());
  afterAll(() => deleteApp(app));

  it('plans without writing, then rebuilds, disables and restores', async () => {
    await fx.seedCourse('course_a');
    await fx.seedCourse('course_hidden', { content: { isHidden: true } });
    await fx.seedCourse('course_test', { scope: TEST_SCOPE });
    await fx.seedInstructor('ins_a');

    expect(await planPublicHome(db)).toMatchObject({
      enabled: true,
      publishedRevision: null,
      sourceDocuments: { courses: 3, instructors: 1 },
      courses: 1,
      instructors: 1,
      limit: null,
      schemaValid: true,
      scopeViolations: [],
      homeChanged: true,
      detailsToWrite: 1,
      detailsToDelete: 0,
      excluded: [
        { path: 'courses/course_test', reason: 'not_public' },
        { path: 'courses/course_hidden', reason: 'no_public_content' },
      ],
    });
    expect(await fx.home()).toBeUndefined();
    expect(await readPublicHomeState(db)).toBeUndefined();

    expect(await runPublicHomeOperator(db, 'rebuild')).toMatchObject({ result: 'published' });
    expect(await planPublicHome(db)).toMatchObject({ homeChanged: false, detailsToWrite: 0 });

    expect(await runPublicHomeOperator(db, 'disable')).toEqual({ deletedDocuments: 2 });
    expect(await fx.home()).toBeUndefined();
    expect(await runPublicHomeOperator(db, 'rebuild')).toMatchObject({ result: 'disabled' });
    expect(await fx.home()).toBeUndefined();

    expect(await runPublicHomeOperator(db, 'enable')).toMatchObject({ result: 'published' });
    expect(await fx.courseIds()).toEqual(['course_a']);
    expect(await fx.details('course_a')).toBeDefined();
  });
});
