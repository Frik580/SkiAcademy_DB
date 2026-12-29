import { doc, writeBatch } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createHomeworkHistory, type HomeworkCursor, type HomeworkPage } from '../../src/features/chat/homeworkHistory';
import { createQueryChatMessages } from '../../functions/src/chat/chatMessagesRead';
import { getStudentHomeworkSources } from '../../src/features/student-cabinet/components/student/studentHomeworkSources';
import type { CabinetSessionItem } from '../../src/features/course-enrollments';
import { confirmLegacyHomeworkSources, getLegacyHomeworkCandidates } from '../../src/features/student-cabinet/components/student/useStudentHomeworkSources';
import {
  clearIntegrationFirestore,
  PROJECT_ID,
  integrationTestEnv,
  seedData,
  setupIntegrationTestEnvironment,
  teardownIntegrationTestEnvironment,
  userProfile,
} from './helpers';

// The pager talks to the real handler in the format of the client.
const server = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../../src/lib/functions/functionsClient', () => ({ callFunction: server.call }));

const adminRequire = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp, deleteApp } = adminRequire('firebase-admin/app');
const { getFirestore } = adminRequire('firebase-admin/firestore');

describe('homework Firestore query and authorization contracts', () => {
  let app: ReturnType<typeof initializeApp>;
  let db: ReturnType<typeof getFirestore>;
  let query: ReturnType<typeof createQueryChatMessages>;
  const getHomeworkThreads = (
    threads: readonly { threadId: string; take?: number; cursor?: HomeworkCursor }[],
    uid: string | null = 'account'
  ) => query({
    ...(uid ? { auth: { uid } } : {}),
    data: {
      threads: threads.map((thread) => ({ take: 20, ...thread })),
      homeworkOnly: true,
      includeArchivedHomework: true,
    },
  } as never) as Promise<{ threads: ({ threadId: string; denied?: true } & Partial<HomeworkPage>)[] }>;
  const getHomeworkPage = (
    threadId: string,
    cursor: HomeworkCursor | null,
    uid: string | null,
    take = 20
  ) => query({
    ...(uid ? { auth: { uid } } : {}),
    data: { threadId, take, homeworkOnly: true, includeArchivedHomework: true, ...(cursor ? { cursor } : {}) },
  } as never) as Promise<HomeworkPage>;

  beforeAll(async () => {
    await setupIntegrationTestEnvironment();
    app = initializeApp({ projectId: PROJECT_ID }, 'homework-query-tests');
    db = getFirestore(app);
    query = createQueryChatMessages(db);
  }, 60_000);
  beforeEach(async () => {
    server.call.mockReset();
    server.call.mockImplementation((_name: string, data: unknown) =>
      query({ auth: { uid: 'account' }, data } as never)
    );
    await clearIntegrationFirestore();
    await seedData(async (context) => {
      const firestore = context.firestore();
      const batch = writeBatch(firestore);
      batch.set(doc(firestore, 'users', 'account'), userProfile('account', 'test@example.com'));
      batch.set(doc(firestore, 'users', 'stranger'), userProfile('stranger', 'other@example.com'));
      batch.set(doc(firestore, 'participant_management_active_owner', 'child-a'), {
        accountId: 'account',
      });
      batch.set(doc(firestore, 'participant_management_active_owner', 'child-b'), {
        accountId: 'other-account',
      });
      for (const thread of ['first', 'second', 'foreign']) {
        batch.set(doc(firestore, 'bookings', thread), {
          party: { participantIds: thread === 'foreign' ? ['child-b'] : ['child-a', 'child-b'] },
          occurrence: { instructorId: 'coach' },
        });
      }
      for (let i = 0; i < 345; i++) {
        const id = String(i).padStart(4, '0');
        batch.set(doc(firestore, 'bookings', 'first', 'messages', id), {
          id: 'untrusted-stored-id',
          bookingId: 'first',
          senderId: 'coach-user',
          senderName: 'Coach',
          senderAvatar: '',
          timestamp: i < 45 ? '2026-01-01T00:00:00.000Z' : '2026-02-01T00:00:00.000Z',
          text: id,
          isHomework: i < 45,
        });
      }
      batch.set(doc(firestore, 'bookings', 'second', 'messages', 'older'), {
        timestamp: '2025-01-01T00:00:00.000Z',
        isHomework: true,
        bookingId: 'second',
        text: 'Older lesson',
      });
      await batch.commit();
    });
  });
  afterAll(async () => {
    if (app) await deleteApp(app);
    await teardownIntegrationTestEnvironment();
  });

  it('reads only participant-scoped course sources, never an enrollment-only orphan chat', async () => {
    await seedData(async (context) => {
      const firestore = context.firestore();
      const batch = writeBatch(firestore);
      for (const id of ['course-a', 'course-b']) {
        batch.set(doc(firestore, 'courses', id), { instructorRosterIds: ['coach'] });
        batch.set(doc(firestore, 'course_chat_access', 'account', 'courses', id), { activeCount: 1 });
        batch.set(doc(firestore, 'bookings', id, 'messages', 'homework'), {
          isHomework: true, timestamp: '2026-11-01T00:00:00Z', text: id,
        });
      }
      batch.set(doc(firestore, 'bookings', 'enrollment-a', 'messages', 'orphan'), {
        isHomework: true, timestamp: '2026-11-02T00:00:00Z', text: 'Must not be read',
      });
      await batch.commit();
    });
    const sessions = [
      { kind: 'course_day', participantId: 'a', courseId: 'course-a', enrollmentId: 'enrollment-a', lifecycleStatus: 'active' },
      { kind: 'course_day', participantId: 'b', courseId: 'course-b', enrollmentId: 'enrollment-b', lifecycleStatus: 'active' },
      { kind: 'course_day', participantId: 'a', courseId: 'cancelled-course', enrollmentId: 'cancelled-enrollment', lifecycleStatus: 'cancelled' },
    ] as CabinetSessionItem[];
    const firestore = integrationTestEnv().authenticatedContext('account').firestore();
    for (const participant of ['a', 'b', 'a']) {
      const ids = getStudentHomeworkSources(sessions, participant).map((source) => source.threadId);
      expect(ids).toEqual([`course-${participant}`]);
      const page = await createHomeworkHistory(ids).next();
      expect(page.messages.map((item) => item.text)).toEqual([`course-${participant}`]);
    }
    await expect(getHomeworkPage('enrollment-a', null, 'account')).rejects.toMatchObject({ code: 'permission-denied' });
    const candidates = getLegacyHomeworkCandidates(sessions, 'a');
    expect((await confirmLegacyHomeworkSources(candidates, 'account', firestore)).sources).toEqual([]);
    await seedData(async (context) => {
      const batch = writeBatch(context.firestore());
      batch.set(doc(context.firestore(), 'bookings', 'enrollment-a'), {
        userId: 'account', courseId: 'course-a', instructorId: 'course_course-a', status: 'completed',
      });
      await batch.commit();
    });
    const confirmed = await confirmLegacyHomeworkSources(candidates, 'account', firestore);
    expect(confirmed.sources.map((source) => source.threadId)).toEqual(['enrollment-a']);
    expect((await getHomeworkPage(confirmed.sources[0].threadId, null, 'account')).messages[0].text).toBe('Must not be read');
    await seedData(async (context) => {
      const batch = writeBatch(context.firestore());
      batch.update(doc(context.firestore(), 'bookings', 'enrollment-a'), { userId: 'stranger' });
      await batch.commit();
    });
    await expect(confirmLegacyHomeworkSources(candidates, 'account', firestore)).resolves.toMatchObject({
      sources: [], denied: ['enrollment-a'],
    });
  });

  it.each([1, 5, 20, 21, 50])(
    'globally merges %i real Firestore sources with cursors, ties and empty streams',
    async (count) => {
      const ids = Array.from({ length: count }, (_, i) => `stream-${String(i).padStart(3, '0')}`);
      const expected: { id: string; threadId: string; timestamp: string }[] = [];
      await seedData(async (context) => {
        const firestore = context.firestore();
        const batch = writeBatch(firestore);
        for (const [index, id] of [...ids, 'empty'].entries()) {
          batch.set(doc(firestore, 'bookings', id), {
            party: { participantIds: ['child-a'] },
            occurrence: { instructorId: 'coach' },
          });
          if (id === 'empty') continue;
          for (let n = 0; n < 5; n++) {
            const timestamp =
              n === 4 && index === count - 1
                ? '2027-01-01T00:00:00.000Z'
                : `2026-01-${String(1 + ((index + n) % 7)).padStart(2, '0')}T00:00:00.000Z`;
            const item = { id: String(n), timestamp, threadId: id };
            expected.push(item);
            batch.set(doc(firestore, 'bookings', id, 'verified_chat_messages', item.id), {
              timestamp,
              text: item.id,
              isHomework: true,
            });
          }
          batch.set(doc(firestore, 'bookings', id, 'verified_chat_messages', 'ordinary'), {
            timestamp: '2028-01-01T00:00:00.000Z',
            isHomework: false,
          });
        }
        await batch.commit();
      });
      const pager = createHomeworkHistory([...ids, ids[0], 'empty', 'foreign']);
      const actual = [];
      let page;
      do {
        page = await pager.next();
        expect(page.messages.length).toBeLessThanOrEqual(20);
        actual.push(
          ...page.messages.map(({ id, timestamp, threadId }) => ({ id, timestamp, threadId }))
        );
      } while (page.hasMore);
      expect(actual).toEqual(
        expected.sort(
          (a, b) =>
            b.timestamp.localeCompare(a.timestamp) ||
            b.threadId.localeCompare(a.threadId) ||
            b.id.localeCompare(a.id)
        )
      );
      expect(actual[0].threadId).toBe(ids.at(-1));
      expect(new Set(actual.map((m) => `${m.threadId}/${m.id}`)).size).toBe(count * 5);
      const heads = server.call.mock.calls.filter(([, data]) => data.threads);
      expect(heads).toHaveLength(Math.ceil((count + 2) / 20));
    },
    // Every page is still guarded by two server-side ACL transactions.
    60_000
  );

  it('authorizes the instructor callable for family lessons and Course IDs and observes revocation', async () => {
    await seedData(async (context) => {
      const firestore = context.firestore();
      const batch = writeBatch(firestore);
      batch.set(doc(firestore, 'users', 'coach-account'), {
        ...userProfile('coach-account', 'coach@example.com'),
        role: 'user',
        instructorId: 'coach',
      });
      batch.set(doc(firestore, 'bookings', 'foreign-instructor'), {
        party: { participantIds: ['child-a'] },
        occurrence: { instructorId: 'someone-else' },
      });
      batch.set(doc(firestore, 'courses', 'course-id'), { instructorRosterIds: ['coach'] });
      batch.set(doc(firestore, 'bookings', 'course-id', 'messages', 'group-homework'), {
        timestamp: '2026-11-07T10:00:00.000Z',
        isHomework: true,
        text: 'Group homework',
        homeworkForParticipantIds: ['child-b'],
      });
      await batch.commit();
    });
    const family = await getHomeworkPage('first', null, 'coach-account');
    expect(family.messages).toHaveLength(20);
    // Course ID is a thread ID even without a Booking document of that ID.
    expect((await getHomeworkPage('course-id', null, 'coach-account')).messages[0].id).toBe(
      'group-homework'
    );
    // Callable access is scoped to the chat. The audience remains in the DTO.
    expect(
      (await getHomeworkPage('course-id', null, 'coach-account')).messages[0].homeworkForParticipantIds
    ).toEqual(['child-b']);
    await expect(getHomeworkPage('foreign-instructor', null, 'coach-account')).rejects.toMatchObject({ code: 'permission-denied' });
    await seedData(async (context) => {
      const batch = writeBatch(context.firestore());
      batch.update(doc(context.firestore(), 'bookings', 'first'), {
        'occurrence.instructorId': 'someone-else',
      });
      await batch.commit();
    });
    await expect(getHomeworkPage('first', family.cursor, 'coach-account')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('returns all 45 old assignments despite 300 later messages; value cursors survive deletion', async () => {
    const first = await getHomeworkPage('first', null, 'account');
    expect(first.messages).toHaveLength(20);
    expect(first.messages.map((m) => m.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => String(44 - i).padStart(4, '0'))
    );
    await seedData(async (context) => {
      const batch = writeBatch(context.firestore());
      batch.delete(doc(context.firestore(), 'bookings', 'first', 'messages', first.cursor!.id));
      await batch.commit();
    });
    const second = await getHomeworkPage('first', first.cursor, 'account');
    const third = await getHomeworkPage('first', second.cursor, 'account');
    expect(
      [...first.messages, ...second.messages, ...third.messages].map((m) => m.id)
    ).toHaveLength(45);
    expect(
      new Set([...first.messages, ...second.messages, ...third.messages].map((m) => m.id)).size
    ).toBe(45);
    expect(third.hasMore).toBe(false);
  });

  it('merges separate lessons and skips denied/deleted threads', async () => {
    const denied: string[] = [];
    const history = createHomeworkHistory(
      ['first', 'second', 'foreign', 'deleted'],
      undefined,
      (id) => denied.push(id)
    );
    const all = [];
    let page;
    do {
      page = await history.next();
      all.push(...page.messages);
    } while (page.hasMore);
    expect(all).toHaveLength(46);
    expect(all.filter((m) => m.threadId === 'second').map((m) => m.id)).toEqual(['older']);
    expect(all.every((m) => m.archived && !m.senderId && !m.senderInstructorId)).toBe(true);
    expect(all.some((m) => ['foreign', 'deleted'].includes(m.threadId))).toBe(false);
    expect(denied.sort()).toEqual(['deleted', 'foreign']);
    await expect(getHomeworkPage('first', null, 'stranger')).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(getHomeworkPage('first', null, null)).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('answers a batch exactly as one request per chat', async () => {
    await seedData(async (context) => {
      const firestore = context.firestore();
      const batch = writeBatch(firestore);
      batch.set(doc(firestore, 'users', 'coach-account'), {
        ...userProfile('coach-account', 'coach@example.com'),
        instructorId: 'coach',
      });
      batch.set(doc(firestore, 'courses', 'course-id'), { instructorRosterIds: ['coach'] });
      batch.set(doc(firestore, 'course_chat_access', 'account', 'courses', 'course-id'), {
        activeCount: 1,
      });
      batch.set(doc(firestore, 'bookings', 'legacy'), {
        userId: 'account',
        courseId: 'course-id',
        instructorId: 'course_course-id',
        status: 'completed',
      });
      for (const id of ['course-id', 'legacy', 'foreign']) {
        batch.set(doc(firestore, 'bookings', id, 'verified_chat_messages', 'homework'), {
          isHomework: true,
          timestamp: '2026-11-01T00:00:00Z',
          text: id,
        });
      }
      await batch.commit();
    });
    const { cursor } = await getHomeworkPage('first', null, 'account');
    const threads = [
      { threadId: 'first', cursor: cursor! },
      { threadId: 'foreign' },
      { threadId: 'second', take: 1 },
      { threadId: 'course-id' },
      { threadId: 'deleted' },
      { threadId: 'legacy' },
    ];
    const answers: Record<string, string[]> = {
      account: ['first', 'second', 'course-id', 'legacy'],
      'coach-account': ['first', 'foreign', 'second', 'course-id', 'legacy'],
      stranger: [],
      unknown: [],
    };
    for (const [uid, allowed] of Object.entries(answers)) {
      const single = await Promise.all(
        threads.map(async ({ threadId, cursor: from, take }) => {
          try {
            return { threadId, ...(await getHomeworkPage(threadId, from ?? null, uid, take)) };
          } catch (error) {
            expect(error).toMatchObject({ code: 'permission-denied' });
            return { threadId, denied: true };
          }
        })
      );
      const batch = await getHomeworkThreads(threads, uid);
      expect(batch.threads).toEqual(single);
      expect(
        batch.threads.filter(({ denied }) => !denied).map(({ threadId }) => threadId)
      ).toEqual(allowed);
    }
  });

  it('withholds a chat that was revoked while its messages were read', async () => {
    const runTransaction = db.runTransaction.bind(db);
    const checks: number[] = [];
    const spy = vi.spyOn(db, 'runTransaction').mockImplementation(async (...args: never[]) => {
      checks.push(checks.length);
      if (checks.length === 2) {
        await db.doc('bookings/first').update({ 'party.participantIds': ['child-b'] });
      }
      return (runTransaction as (...input: never[]) => Promise<unknown>)(...args);
    });
    try {
      const { threads } = await getHomeworkThreads([{ threadId: 'first' }, { threadId: 'second' }]);
      expect(checks).toHaveLength(2);
      expect(threads[0]).toEqual({ threadId: 'first', denied: true });
      expect(threads[1].messages?.map(({ id }) => id)).toEqual(['older']);
    } finally {
      spy.mockRestore();
    }
  });

  it('fails as a whole when a chat cannot be checked', async () => {
    const spy = vi
      .spyOn(db, 'runTransaction')
      .mockRejectedValueOnce(Object.assign(new Error('unavailable'), { code: 14 }));
    await expect(getHomeworkThreads([{ threadId: 'first' }])).rejects.toThrow('unavailable');
    spy.mockRestore();
  });

  it('refuses anonymous, oversized, repeated and non-homework batches', async () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ threadId: `chat-${i}` }));
    await expect(getHomeworkThreads(ids(1), null)).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    await expect(getHomeworkThreads(ids(20))).resolves.toBeDefined();
    for (const threads of [
      [],
      ids(21),
      [{ threadId: 'first' }, { threadId: 'first' }],
      [{ threadId: 'first', take: 21 }],
      [{ threadId: '../users' }],
    ]) {
      await expect(getHomeworkThreads(threads)).rejects.toMatchObject({ code: 'invalid-argument' });
    }
    await expect(
      query({
        auth: { uid: 'account' },
        data: { threads: [{ threadId: 'first', take: 1 }], homeworkOnly: false },
      } as never)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('checks access to 3 and to 15 chats with the same number of requests', async () => {
    const ids = Array.from({ length: 15 }, (_, i) => `lesson-${i}`);
    await seedData(async (context) => {
      const batch = writeBatch(context.firestore());
      for (const id of ids) {
        batch.set(doc(context.firestore(), 'bookings', id), {
          party: { participantIds: ['child-b', 'child-a'] },
          occurrence: { instructorId: 'coach' },
        });
      }
      await batch.commit();
    });
    const runTransaction = db.runTransaction.bind(db);
    const count = async (size: number) => {
      const requests: string[][] = [];
      const spy = vi.spyOn(db, 'runTransaction').mockImplementation(((
        run: (tx: unknown) => Promise<unknown>,
        options: never
      ) =>
        runTransaction((tx: { getAll: (...refs: { path: string }[]) => Promise<unknown> }) => {
          return run({
            getAll: (...refs: { path: string }[]) => {
              requests.push(refs.map(({ path }) => path));
              return tx.getAll(...refs);
            },
          });
        }, options)) as never);
      const { threads } = await getHomeworkThreads(
        ids.slice(0, size).map((threadId) => ({ threadId, take: 1 }))
      );
      spy.mockRestore();
      expect(threads.some(({ denied }) => denied)).toBe(false);
      return requests;
    };
    const small = await count(3);
    const large = await count(15);
    // Account, Bookings, Courses, first and second Participant; before and after the messages.
    expect(small).toHaveLength(10);
    expect(large).toHaveLength(10);
    for (const check of [large.slice(0, 5), large.slice(5)]) {
      expect(check.flat()).toHaveLength(new Set(check.flat()).size);
      expect(check.map(({ length }) => length)).toEqual([1, 15, 15, 1, 1]);
    }
  });
});
