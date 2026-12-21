import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PublicPhoneDecisionsSchema,
  applyPublicInstructorPhones,
  checkPublicInstructorPhones,
  planPublicInstructorPhones,
} from './publicInstructorPhoneMigration';

let app: App;
let db: Firestore;
const instructor = (id: string) => db.doc(`instructors/${id}`);
const decide = (...items: [id: string, end: string][]) =>
  PublicPhoneDecisionsSchema.parse(
    items.map(([instructorId, numberEndsWith]) => ({
      instructorId,
      publish: true,
      numberEndsWith,
      confirmedBy: 'Owner, by phone',
      confirmedAt: '2026-12-21',
    }))
  );

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('published phone migration', () => {
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-ski-school-e2e' }, randomUUID());
    db = getFirestore(app);
  });
  beforeEach(async () => {
    await db.recursiveDelete(db.collection('instructors'));
    await Promise.all([
      instructor('ins_old').set({ phoneNumber: '+7 700 000 11 22', revision: 4 }),
      instructor('ins_ready').set({ phoneNumber: '+7 1', publicPhoneNumber: '+7 701 111 22 33' }),
      instructor('ins_none').set({ name: 'No phone' }),
      instructor('ins_test').set({
        phoneNumber: '+7 700 000 33 44',
        dataScope: 'test',
        testSessionId: 'test_session_01',
      }),
    ]);
  });
  afterAll(() => deleteApp(app));

  it('plans with masked numbers and writes nothing', async () => {
    const before = (await instructor('ins_old').get()).updateTime!;
    const plan = await planPublicInstructorPhones(db);
    expect(plan).toEqual({
      instructors: 3,
      alreadyPublished: 1,
      withoutAnyNumber: 1,
      needConfirmation: [
        { instructorId: 'ins_old', previousNumberEndsWith: '1122', validFormat: true },
      ],
    });
    expect((await instructor('ins_old').get()).updateTime!.isEqual(before)).toBe(true);
  });

  it('publishes only a confirmed number and keeps the private one', async () => {
    await applyPublicInstructorPhones(db, decide(['ins_old', '1122']));
    expect((await instructor('ins_old').get()).data()).toMatchObject({
      phoneNumber: '+7 700 000 11 22',
      publicPhoneNumber: '+7 700 000 11 22',
      revision: 5,
    });
  });

  it('refuses the whole list when one record does not match', async () => {
    const decisions = decide(
      ['ins_old', '1122'],
      ['ins_ready', '2233'],
      ['ins_none', '0000'],
      ['ins_test', '3344'],
      ['ins_missing', '0000']
    );
    expect((await checkPublicInstructorPhones(db, decisions)).map((item) => item.refusal)).toEqual([
      null,
      'already_published',
      'no_previous_number',
      'not_live',
      'not_found',
    ]);
    await expect(applyPublicInstructorPhones(db, decisions)).rejects.toThrow('Nothing was changed');
    expect((await instructor('ins_old').get()).data()).not.toHaveProperty('publicPhoneNumber');
    await expect(applyPublicInstructorPhones(db, decide(['ins_old', '9999']))).rejects.toThrow(
      'number_mismatch'
    );
  });
});
