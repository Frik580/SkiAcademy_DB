import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import {
  accountActorRef,
  AccountIdSchema,
  BookingIdSchema,
  BookingProposalSchema,
  CourseEnrollmentSchema,
  ParticipantAchievementsSchema,
  participantLessonFeedbackIdFromLessonParticipant,
  paymentIdFromCourseEnrollmentId,
  timestampFromDate,
  type ParticipantId,
} from '@ski-academy/shared-domain';
import {
  cabinetAdminAccountId,
  cabinetCourseId,
  cabinetDocuments,
  cabinetInstructorAccountId,
  cabinetInstructorId,
  cabinetNow,
  cabinetRelationshipParticipantId as person,
  clearCabinetDocuments,
  recordCabinetRequests,
  writeCabinetDocuments,
} from './cabinetReadEmulatorFixtures';
import { queryAdminGuestFundsReadModel } from './adminGuestFundsReadModels';
import { queryAdminIdentityReadModels } from './adminIdentityReadModels';
import { queryCourseAttendanceReadModels } from './courseAttendanceReadModels';
import { queryCourseCatalogReadModels } from './courseCatalogReadModels';
import { queryCourseEnrollmentReadModels } from './courseEnrollmentReadModels';
import { createQueryBookingProposalReadModelsHandler } from './queryBookingProposalReadModelsCallable';
import { createQueryCourseEnrollmentReadModelsHandler } from './queryCourseEnrollmentReadModelsCallable';
import { createQueryInstructorReviewReadModelsHandler } from './queryInstructorReviewReadModelsCallable';
import { createQueryLessonBookingReadModelsHandler } from './queryLessonBookingReadModelsCallable';
import { createQueryManagedParticipantPickerReadModelsHandler } from './queryManagedParticipantPickerReadModelsCallable';
import { createQueryParticipantAchievementsReadModelsHandler } from './queryParticipantAchievementsReadModelsCallable';
import { createQueryParticipantLessonFeedbackReadModelsHandler } from './queryParticipantLessonFeedbackReadModelsCallable';
import { createQueryParticipantOccupancyReadModelsHandler } from './queryParticipantOccupancyReadModelsCallable';
import { createQueryParticipantProgressReadModelsHandler } from './queryParticipantProgressReadModelsCallable';

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;
const DELAY_MS = 15;
const familyAccountId = AccountIdSchema.parse('account_cabinet_payer_000');
const strangerAccountId = AccountIdSchema.parse('account_cabinet_stranger');
const stamp = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const thisHour = timestampFromDate(new Date(new Date().setMinutes(0, 0, 0)));
const metadata = {
  revision: 1,
  createdAt: stamp,
  updatedAt: stamp,
  audit: {
    createdByCommandId: 'command_cabinet_rest',
    lastChangedByCommandId: 'command_cabinet_rest',
    correlationId: 'correlation_cabinet_rest',
  },
};
const pad = (index: number) => String(index).padStart(3, '0');
const times = <T>(count: number, make: (index: number) => T) =>
  Array.from({ length: count }, (_, index) => make(index));
/** Every fourth Participant of the fixture has blocked the instructor. */
const isBlocked = (index: number) => index % 4 === 3;

let app: App;
let firestore: Firestore;

/** A family with Courses, proposals and coach notes; `people` Participants of one Account. */
function familyDocuments(size: { people: number; courses?: number; proposals?: number }) {
  const { people, courses = 0, proposals = 0 } = size;
  const documents = cabinetDocuments({ relationships: people, courses });
  for (const accountId of [familyAccountId, strangerAccountId]) {
    documents.set(`users/${accountId}`, {
      accountId,
      lifecycle: { status: 'active' },
      role: 'user',
      ...metadata,
    });
  }
  for (const [path, data] of documents) {
    if (path.startsWith('participant_management/')) {
      documents.set(path, { ...data, accountId: familyAccountId });
    }
  }
  times(people, (index) => {
    const participantId = person(index);
    documents.set(
      `participant_achievements/${participantId}`,
      ParticipantAchievementsSchema.parse({ participantId, earned: {}, ...metadata })
    );
    times(2, (lesson) => {
      const lessonBookingId = BookingIdSchema.parse(`booking_rest_${pad(index)}_${lesson}`);
      const feedbackId = participantLessonFeedbackIdFromLessonParticipant({
        participantId,
        lessonBookingId,
      });
      documents.set(`participant_lesson_feedback/${feedbackId}`, {
        feedbackId,
        participantId,
        lessonBookingId,
        instructorId: cabinetInstructorId,
        items: [{ itemId: 'item_0', text: `Note ${index} ${lesson}` }],
        completedItemIds: [],
        lessonStartsAt: { seconds: stamp.seconds + lesson, nanoseconds: 0 },
        lessonDate: '2026-01-01',
        ...metadata,
      });
    });
  });
  times(proposals, (index) => {
    const pair = index % 3 === 0 && people > 1;
    const proposal = BookingProposalSchema.parse({
      proposalId: `booking_proposal_rest_${pad(index)}`,
      participantIds: pair
        ? [person(index % people), person((index + 1) % people)]
        : [person(index % people)],
      instructorId: cabinetInstructorId,
      proposedService: {
        interval: {
          startsAt: timestampFromDate(new Date(Date.UTC(2030, 0, 1 + index, 5))),
          endsAt: timestampFromDate(new Date(Date.UTC(2030, 0, 1 + index, 6))),
        },
        timeZone: 'Asia/Almaty',
      },
      lifecycle: { status: 'open' },
      ...metadata,
      // An old proposal has expired and cannot be accepted by anybody.
      createdAt: thisHour,
      updatedAt: thisHour,
    });
    documents.set(`booking_proposals/${proposal.proposalId}`, { ...proposal });
  });
  return documents;
}

const enrollmentId = (index: number) => `course_enrollment_rest_${pad(index)}`;
function addEnrollment(
  documents: Map<string, Record<string, unknown>>,
  index: number,
  participantId: ParticipantId,
  course: number,
  lifecycle: Record<string, unknown>
) {
  const id = enrollmentId(index);
  const enrollment = CourseEnrollmentSchema.parse({
    enrollmentId: id,
    participantId,
    courseId: cabinetCourseId(course),
    originalCourseId: cabinetCourseId(course),
    attribution: { bookingOrigin: 'account', bookedBy: accountActorRef(familyAccountId) },
    lifecycle,
    paymentId: paymentIdFromCourseEnrollmentId(id),
    payerAccountId: familyAccountId,
    ...metadata,
  });
  documents.set(`course_enrollments/${id}`, { ...enrollment });
  documents.set(`payments/${enrollment.paymentId}`, {
    paymentId: enrollment.paymentId,
    subjectType: 'course_enrollment',
    subjectId: id,
    currency: 'KZT',
    originalPrice: 50_000,
    price: 50_000,
    paidAmount: 50_000,
    refundedAmount: 0,
    retainedAmount: 50_000,
    settledAmount: 50_000,
    writtenOffAmount: 0,
    outstandingAmount: 0,
    paymentStatus: 'paid',
    payerAccountId: familyAccountId,
    incrementalRequirements: [],
    eventRevision: 1,
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
}
/** `people` Participants, each in a Course of their own. */
function enrolledFamily(people: number, courses = people) {
  const documents = familyDocuments({ people, courses });
  times(people, (index) =>
    addEnrollment(documents, index, person(index), index % courses, { status: 'confirmed' })
  );
  return documents;
}

const call = async <T>(
  handler: (request: CallableRequest<Record<string, unknown>>) => Promise<T>,
  accountId: string,
  data: Record<string, unknown>
) => handler({ auth: { uid: accountId, token: {} }, data } as never);
const record = <T>(_name: string, _size: number, run: () => Promise<T>) =>
  recordCabinetRequests(firestore, DELAY_MS, run);
const instructor = {
  accountId: cabinetInstructorAccountId,
  instructorId: cabinetInstructorId,
  now: cabinetNow,
};

async function clear() {
  await clearCabinetDocuments(firestore);
  for (const collection of [
    'booking_proposals',
    'course_enrollments',
    'participant_achievements',
    'participant_lesson_feedback',
  ]) {
    await firestore.recursiveDelete(firestore.collection(collection));
  }
}

describeEmulator('remaining cabinet reads in batches (CA-PERF-05-3)', () => {
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-ski-school-e2e' }, 'remaining-read-batching');
    firestore = getFirestore(app);
  });
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await deleteApp(app);
  });

  /** Reads a small and a large cabinet and expects the same number of waits. */
  async function expectSameWaits<T>(
    name: string,
    sizes: readonly [number, number],
    documents: (size: number) => Map<string, Record<string, unknown>>,
    read: (size: number) => Promise<T>
  ): Promise<readonly [T, T]> {
    const results: T[] = [];
    const waves: number[] = [];
    for (const size of sizes) {
      await clear();
      await writeCabinetDocuments(firestore, documents(size));
      const log = await record(name, size, () => read(size));
      results.push(log.result);
      waves.push(log.waves);
    }
    expect(waves[1], name).toBeLessThanOrEqual(waves[0]!);
    return [results[0]!, results[1]!];
  }

  it('reads Courses, payments and Participants of an Account together', async () => {
    const [, large] = await expectSameWaits(
      'enrollments of an Account',
      [2, 20],
      (size) => enrolledFamily(size),
      () =>
        queryCourseEnrollmentReadModels(
          firestore,
          { scope: 'account_hot', pageSize: 25 },
          { accountId: familyAccountId, now: new Date('2026-01-15T00:00:00.000Z') }
        )
    );
    expect(large.items.map((item) => 'enrollmentId' in item && item.enrollmentId)).toEqual(
      times(20, enrollmentId)
    );
    expect(large.items.map((item) => 'courseId' in item && item.courseId)).toEqual(
      times(20, cabinetCourseId)
    );
  }, 60_000);

  it('reads the Participants of a Course roster and of its attendance together', async () => {
    const documents = (size: number) => enrolledFamily(size, 2);
    const [, roster] = await expectSameWaits('course roster', [4, 24], documents, () =>
      queryCourseEnrollmentReadModels(
        firestore,
        { scope: 'instructor_roster', courseId: cabinetCourseId(1), pageSize: 25 },
        instructor
      )
    );
    expect(roster.items).toHaveLength(12);
    const [, attendance] = await expectSameWaits('course attendance', [4, 24], documents, () =>
      queryCourseAttendanceReadModels(
        firestore,
        { scope: 'instructor_roster', courseId: cabinetCourseId(1) },
        instructor
      )
    );
    expect(attendance.items.map((item) => item.participantId)).toEqual(
      times(12, (index) => person(index * 2 + 1))
    );
  }, 60_000);

  it('reads the days of the whole catalogue together and keeps the order of titles', async () => {
    const title = (index: number) => `Course ${pad(99 - index)}`;
    const [, catalogue] = await expectSameWaits(
      'course catalogue',
      [2, 30],
      (size) => cabinetDocuments({ courses: size, courseTitle: title }),
      () => queryCourseCatalogReadModels(firestore, { scope: 'public' }, { now: cabinetNow })
    );
    expect(catalogue.items.map((item) => item.title)).toEqual(times(30, title).reverse());
  }, 60_000);

  it('reads proposals of a family together and hides none of its blocks', async () => {
    const read = (accountId: string, scope: string) => () =>
      call(createQueryBookingProposalReadModelsHandler(firestore), accountId, { scope });
    const [, family] = await expectSameWaits(
      'proposals of an Account',
      [2, 9],
      (size) => familyDocuments({ people: size, proposals: size * 2 }),
      read(familyAccountId, 'account_open')
    );
    expect(family.items).toHaveLength(18);
    for (const item of family.items) {
      const index = Number(item.proposalId.slice(-3));
      const party = index % 3 === 0 ? [index % 9, (index + 1) % 9] : [index % 9];
      expect(item.authorizedActions.canAccept, item.proposalId).toBe(!party.some(isBlocked));
    }
    const [, coach] = await expectSameWaits(
      'proposals of an instructor',
      [2, 9],
      (size) => familyDocuments({ people: size, proposals: size * 2 }),
      read(cabinetInstructorAccountId, 'instructor_open')
    );
    expect(coach.items).toHaveLength(18);

    // A proposal shared with a Participant of another Account stays hidden.
    await clear();
    const documents = familyDocuments({ people: 2, proposals: 2 });
    const management = `participant_management/management_${person(1)}`;
    documents.set(management, { ...documents.get(management)!, accountId: strangerAccountId });
    await writeCabinetDocuments(firestore, documents);
    const own = await read(familyAccountId, 'account_open')();
    expect(own.items.map((item) => item.proposalId)).toEqual([]);
    const foreign = await read(strangerAccountId, 'account_open')();
    expect(foreign.items.map((item) => item.proposalId)).toEqual(['booking_proposal_rest_001']);
  }, 60_000);

  const familyReads = [
    ['achievements', 'managed', createQueryParticipantAchievementsReadModelsHandler],
    ['progress', 'managed', createQueryParticipantProgressReadModelsHandler],
    ['coach notes', 'managed_participant', createQueryParticipantLessonFeedbackReadModelsHandler],
  ] as const;
  it.each(familyReads)(
    'reads %s of a family together and refuses each foreign or revoked Participant',
    async (name, scope, create) => {
      const handler = create(firestore);
      const read = (accountId: string, indexes: readonly number[]) =>
        call<{ readonly scope: string }>(handler, accountId, {
          scope,
          participantIds: indexes.map(person),
        });
      const all = (size: number) => times(size, (index) => index);
      const [, large] = await expectSameWaits(
        `${name} of a family`,
        [2, 8],
        (size) => familyDocuments({ people: size }),
        (size) => read(familyAccountId, all(size))
      );
      const { items } = large as unknown as { items: { participantId: string }[] };
      expect([...new Set(items.map((item) => item.participantId))]).toEqual(times(8, person));

      const refused = { code: 'permission-denied' };
      await expect(read(strangerAccountId, [0])).rejects.toMatchObject(refused);
      // The last record of the batch decides as much as the first one.
      const management = firestore.doc(`participant_management/management_${person(7)}`);
      await management.update({ accountId: strangerAccountId });
      await expect(read(familyAccountId, all(8))).rejects.toMatchObject(refused);
      await management.update({
        accountId: familyAccountId,
        status: 'ended',
        endedAt: metadata.createdAt,
      });
      await expect(read(familyAccountId, all(8))).rejects.toMatchObject(refused);
      await expect(read(familyAccountId, all(7))).resolves.toMatchObject({ scope });
      await firestore
        .doc(`users/${familyAccountId}`)
        .update({ lifecycle: { status: 'suspended', suspendedAt: metadata.createdAt } });
      await expect(read(familyAccountId, [0])).rejects.toMatchObject(refused);
    },
    60_000
  );

  /** Waits and documents of the first reads of a cabinet of four people without lessons. */
  const cabinetFirstReads = [
    ['list of people', createQueryManagedParticipantPickerReadModelsHandler, {}, 2, 9],
    ['progress', createQueryParticipantProgressReadModelsHandler, { scope: 'managed' }, 2, 17],
    [
      'achievements',
      createQueryParticipantAchievementsReadModelsHandler,
      { scope: 'managed' },
      2,
      17,
    ],
    ['lessons', createQueryLessonBookingReadModelsHandler, { scope: 'account_hot' }, 3, 9],
    ['courses', createQueryCourseEnrollmentReadModelsHandler, { scope: 'account_hot' }, 3, 9],
    [
      'own reviews',
      createQueryInstructorReviewReadModelsHandler,
      { scope: 'account_reviews', bookingIds: ['booking_first_reads'] },
      4,
      10,
    ],
  ] as const;
  it.each(cabinetFirstReads)(
    'reads the management of the Account with the Account itself: %s (CA-PERF-06)',
    async (_name, create, data, waves, documents) => {
      const handler = create(firestore) as unknown as Parameters<typeof call>[0];
      await writeCabinetDocuments(firestore, familyDocuments({ people: 4 }));
      const log = await record('first read', 4, () => call(handler, familyAccountId, data));
      expect(log.waves).toBeLessThanOrEqual(waves);
      expect(log.documents).toBeLessThanOrEqual(documents);

      // The early read gives nothing to an Account that is refused.
      const account = firestore.doc(`users/${familyAccountId}`);
      await account.update({ lifecycle: { status: 'suspended', suspendedAt: metadata.createdAt } });
      await expect(call(handler, familyAccountId, data)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    },
    60_000
  );

  it('reads the days of all Courses of a Participant together', async () => {
    const [small, large] = await expectSameWaits(
      'occupancy of a Participant',
      [2, 10],
      (size) => {
        const documents = familyDocuments({ people: 1, courses: size });
        times(size, (index) =>
          addEnrollment(documents, index, person(0), index, { status: 'confirmed' })
        );
        return documents;
      },
      () =>
        call(createQueryParticipantOccupancyReadModelsHandler(firestore), familyAccountId, {
          scope: 'account_participant_day',
          participantIds: [person(0)],
          localDate: '2026-02-01',
          timeZone: 'Asia/Almaty',
          windowDays: 14,
        })
    );
    const taken = (result: typeof small) =>
      result.item.items.flatMap((slice) => slice.occupancy).length;
    expect(taken(small)).toBe(4);
    expect(taken(large)).toBe(20);
  }, 60_000);

  it('reads the Participants an administrator can choose together', async () => {
    const actor = { kind: 'administrator' as const, accountId: cabinetAdminAccountId };
    const [, large] = await expectSameWaits(
      'eligible Participants',
      [2, 20],
      (size) => familyDocuments({ people: size }),
      () =>
        queryAdminIdentityReadModels(firestore, actor, {
          scope: 'admin_eligible_participants',
          accountId: familyAccountId,
        })
    );
    expect(large.scope === 'admin_eligible_participants' && large.items).toHaveLength(20);
    const picker = await record('participant picker', 20, () =>
      call(createQueryManagedParticipantPickerReadModelsHandler(firestore), familyAccountId, {})
    );
    expect(picker.result.items).toHaveLength(20);
  }, 60_000);

  it('builds a page of guest funds together and turns pages without gaps', async () => {
    const [, page] = await expectSameWaits(
      'guest funds',
      [10, 100],
      (lessons) => cabinetDocuments({ lessons }),
      () => queryAdminGuestFundsReadModel(firestore, { scope: 'admin_guest_funds', pageSize: 50 })
    );
    expect(page.items).toHaveLength(20);
    const rows: string[] = [];
    let cursor: string | undefined;
    do {
      const next = await queryAdminGuestFundsReadModel(firestore, {
        scope: 'admin_guest_funds',
        pageSize: 3,
        ...(cursor ? { cursor } : {}),
      });
      expect(next.items.length).toBeLessThanOrEqual(3);
      rows.push(...next.items.map((item) => item.rowId));
      cursor = next.nextCursor;
    } while (cursor);
    expect(rows).toEqual(page.items.map((item) => item.rowId));
  }, 60_000);
});
