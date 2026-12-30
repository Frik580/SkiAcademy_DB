import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { deleteDoc, doc, setDoc, writeBatch } from 'firebase/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAdminFirestore } from '../../functions/src/adminFirestore';
import { handleChatMessagesStream } from '../../functions/src/chat/chatMessagesStream';
import type { ChatMessage } from '../../src/types';
import {
  clearIntegrationFirestore,
  PROJECT_ID,
  seedData,
  setupIntegrationTestEnvironment,
  teardownIntegrationTestEnvironment,
  userProfile,
} from './helpers';

const adminRequire = createRequire(new URL('../../functions/package.json', import.meta.url));
const { deleteApp, initializeApp } = adminRequire('firebase-admin/app');
const { getAuth } = adminRequire('firebase-admin/auth');
const { v1 } = adminRequire('firebase-admin/firestore');

const firebase = vi.hoisted(() => ({
  app: { options: { projectId: '' } },
  auth: { currentUser: null as { uid: string; getIdToken: () => Promise<string> } | null },
  firebaseEmulatorConfig: { useEmulators: true, host: '127.0.0.1', ports: { functions: 0 } },
}));
vi.mock('../../src/infrastructure/firebase', () => firebase);
import { subscribeToChatMessages } from '../../src/features/chat/chatService';
import {
  subscribeChatThreadsMessages,
  subscribeLatestChatMessages,
} from '../../src/features/chat/chatMessagesStreamClient';

async function createAuthEmulatorUser(host: string) {
  const response = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true }),
    }
  );
  expect(response.ok).toBe(true);
  const { localId, idToken } = (await response.json()) as { localId: string; idToken: string };
  expect(localId).toBeTruthy();
  expect(idToken).toBeTruthy();
  return { uid: localId, getIdToken: async () => idToken };
}

describe('coach/full-chat SSE over Auth and Firestore emulators', { timeout: 30_000 }, () => {
  let app: ReturnType<typeof initializeApp>;
  let server: Server;
  let account: Awaited<ReturnType<typeof createAuthEmulatorUser>>;
  let stranger: typeof account;
  let closedStreams = 0;
  const stops: (() => void)[] = [];
  const requests = new Set<Promise<void>>();
  const listens = new Set<Promise<void>>();
  let drainChecks: () => Promise<void>;
  const streamPath = `/${PROJECT_ID}/us-central1/chatMessagesStream`;

  beforeAll(async () => {
    const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    if (!authHost || !/^(127\.0\.0\.1|localhost):\d+$/.test(authHost)) {
      throw new Error('Local Firebase Auth emulator required');
    }
    if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
    await setupIntegrationTestEnvironment();
    // Unsubscribe ends the writable side before the emulator finishes removing the watch.
    // Observe the final gRPC status without replacing any Firestore operations.
    const client = v1.FirestoreClient.prototype;
    const listen = client.listen;
    const watch = vi.spyOn(client, 'listen').mockImplementation(function (
      this: typeof client,
      ...args
    ) {
      const stream = listen.apply(this, args);
      const done = new Promise<void>((resolve) => stream.once('status', resolve));
      listens.add(done);
      void done.then(() => listens.delete(done));
      return stream;
    });
    app = initializeApp({ projectId: PROJECT_ID });
    [account, stranger] = await Promise.all([
      createAuthEmulatorUser(authHost),
      createAuthEmulatorUser(authHost),
    ]);

    // Run the deployed HTTP handler over loopback without starting Functions triggers.
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== streamPath) {
        response.writeHead(404).end();
        return;
      }
      const closed = new Promise<void>((resolve) => {
        response.once('close', () => {
          if (response.getHeader('Content-Type') === 'text/event-stream') closedStreams++;
          resolve();
        });
      });
      const handled = handleChatMessagesStream(
        {
          method: request.method,
          query: Object.fromEntries(url.searchParams),
          get: (name: string) => request.headers[name.toLowerCase()],
        } as Parameters<typeof handleChatMessagesStream>[0],
        Object.assign(response, {
          set: response.setHeader.bind(response),
          status(code: number) {
            response.statusCode = code;
            return this;
          },
          json(value: unknown) {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify(value));
          },
        }) as unknown as Parameters<typeof handleChatMessagesStream>[1]
      ).catch((error: Error) => response.destroy(error));
      // The handler returns after installing listeners. Only close runs their unsubscribes.
      const done = Promise.all([handled, closed]).then(() => {
        requests.delete(done);
      });
      requests.add(done);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, firebase.firebaseEmulatorConfig.host, resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('SSE listener has no TCP port');
    firebase.app.options.projectId = PROJECT_ID;
    firebase.firebaseEmulatorConfig.ports.functions = address.port;
    return () => watch.mockRestore();
  });

  beforeEach(async () => {
    const verify = vi.spyOn(getAuth(app), 'verifyIdToken');
    const checks = vi.spyOn(getAdminFirestore(), 'runTransaction');
    drainChecks = async () => {
      // An in-flight refresh can start a read after token verification. Denials and
      // the simulated Auth outage are handled by the stream and asserted by the tests.
      await Promise.allSettled(verify.mock.results.map(({ value }) => value));
      await Promise.allSettled(checks.mock.results.map(({ value }) => value));
      verify.mockRestore();
      checks.mockRestore();
    };
    await clearIntegrationFirestore();
    await seedData(async (context) => {
      const firestore = context.firestore();
      const batch = writeBatch(firestore);
      for (const user of [account, stranger]) {
        batch.set(
          doc(firestore, 'users', user.uid),
          userProfile(user.uid, `${user.uid}@example.com`)
        );
      }
      batch.set(doc(firestore, 'participant_management_active_owner', 'child'), {
        accountId: account.uid,
      });
      batch.set(doc(firestore, 'bookings', 'lesson'), {
        party: { participantIds: ['child'] },
        occurrence: { instructorId: 'coach' },
      });
      for (let i = 0; i < 105; i++) {
        const id = String(i).padStart(3, '0');
        batch.set(doc(firestore, 'bookings', 'lesson', 'messages', id), {
          id,
          text: id,
          senderId: 'unverified-coach',
          senderName: 'Unverified coach',
          senderRole: 'instructor',
          timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          ...(i === 104
            ? {
                attachmentType: 'video',
                attachmentUrl: 'chat-media:chat/lesson/video.webm',
                attachmentName: 'video.webm',
                attachmentSize: 80,
                text: 'Video comment',
              }
            : {}),
        });
      }
      batch.set(doc(firestore, 'bookings', 'lesson', 'verified_chat_messages', '103'), {
        text: 'Verified duplicate ID',
        senderId: account.uid,
        senderRole: 'client',
        timestamp: '2026-01-01T00:00:00.000Z',
      });
      await batch.commit();
    });
    firebase.auth.currentUser = account;
  });

  afterEach(async () => {
    stops.splice(0).forEach((stop) => stop());
    firebase.auth.currentUser = null;
    await Promise.all(requests);
    await drainChecks();
    await Promise.all(listens);
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
    if (app) await deleteApp(app);
    await teardownIntegrationTestEnvironment();
  });

  const archiveWindow = Array.from({ length: 98 }, (_, index) =>
    String(102 - index).padStart(3, '0')
  );

  it('merges two sources into a 100-message window, updates live and stops after unsubscribe', async () => {
    const results: ChatMessage[][] = [];
    const error = vi.fn();
    const receive = (messages: ChatMessage[]) => results.push(messages);
    const stop = subscribeToChatMessages('lesson', receive, error);
    stops.push(stop);
    await vi.waitFor(() => expect(results.at(-1)).toHaveLength(100), { timeout: 5_000 });
    expect(results.at(-1)?.map(({ id }) => id)).toEqual(['103', '104', ...archiveWindow]);
    expect(results.at(-1)?.[0]).toMatchObject({ id: '103', text: 'Verified duplicate ID' });
    expect(results.at(-1)?.[1]).toMatchObject({
      id: '104',
      text: 'Video comment',
      archived: true,
      senderId: '',
      senderRole: 'client',
      senderName: '',
      ownedByViewer: false,
      attachmentType: 'video',
      attachmentUrl: 'chat-media:chat/lesson/video.webm',
      attachmentName: 'video.webm',
      attachmentSize: 80,
    });

    const writeVerified = (id: string, timestamp: string) =>
      seedData(async (context) => {
        await setDoc(doc(context.firestore(), 'bookings', 'lesson', 'verified_chat_messages', id), {
          text: 'New realtime reply',
          timestamp,
        });
      });
    await writeVerified('live', '2026-02-01T00:00:00.000Z');
    await vi.waitFor(() => expect(results.at(-1)?.[0]?.id).toBe('live'));
    expect(results.at(-1)?.map(({ id }) => id)).toEqual([
      'live',
      '103',
      '104',
      ...archiveWindow.slice(0, -1),
    ]);
    expect(error).not.toHaveBeenCalled();

    const count = results.length;
    const closedBefore = closedStreams;
    stops.pop()?.();
    await vi.waitFor(() => expect(closedStreams).toBe(closedBefore + 1));
    const control = vi.fn();
    stops.push(subscribeToChatMessages('lesson', control));
    await vi.waitFor(() => expect(control.mock.lastCall?.[0][0]?.id).toBe('live'));
    await writeVerified('after-stop', '2026-03-01T00:00:00.000Z');
    await vi.waitFor(() => expect(control.mock.lastCall?.[0][0]?.id).toBe('after-stop'));
    expect(results).toHaveLength(count);
  });

  it('rejects foreign and unauthenticated clients and clears messages after access is revoked', async () => {
    const url = `http://127.0.0.1:${firebase.firebaseEmulatorConfig.ports.functions}${streamPath}?threadId=lesson`;
    for (const user of [stranger, null]) {
      const response = await fetch(url, {
        headers: user ? { Authorization: `Bearer ${await user.getIdToken()}` } : {},
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'Chat access denied.' });
      firebase.auth.currentUser = user;
      const receive = vi.fn();
      const fail = vi.fn();
      stops.push(subscribeToChatMessages('lesson', receive, fail));
      await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce());
      expect(receive.mock.calls).toEqual([[[]]]);
    }

    firebase.auth.currentUser = account;
    const receive = vi.fn();
    const fail = vi.fn();
    stops.push(subscribeToChatMessages('lesson', receive, fail));
    await vi.waitFor(() => expect(receive.mock.lastCall?.[0]).toHaveLength(100), {
      timeout: 5_000,
    });
    const closedBefore = closedStreams;
    await seedData(async (context) => {
      await deleteDoc(doc(context.firestore(), 'participant_management_active_owner', 'child'));
    });
    await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce());
    expect(receive.mock.lastCall).toEqual([[]]);
    await vi.waitFor(() => expect(closedStreams).toBe(closedBefore + 1));
    const afterRevocation = vi.fn();
    const denied = vi.fn();
    stops.push(subscribeToChatMessages('lesson', afterRevocation, denied));
    await vi.waitFor(() => expect(denied).toHaveBeenCalledOnce());
    expect(afterRevocation.mock.calls).toEqual([[[]]]);
  });

  describe('shared stream', () => {
    const at = (second: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, second)).toISOString();
    const write = (threadId: string, id: string, senderId: string, second: number) =>
      seedData(async (context) => {
        await setDoc(doc(context.firestore(), 'bookings', threadId, 'verified_chat_messages', id), {
          text: id,
          senderId,
          timestamp: at(second),
        });
      });
    const ids = Array.from({ length: 24 }, (_, i) => `shared-${i}`);

    beforeEach(async () => {
      await seedData(async (context) => {
        const firestore = context.firestore();
        const batch = writeBatch(firestore);
        batch.set(doc(firestore, 'participant_management_active_owner', 'second-child'), {
          accountId: account.uid,
        });
        for (const [index, id] of ids.entries()) {
          batch.set(doc(firestore, 'bookings', id), {
            party: { participantIds: [index % 2 ? 'second-child' : 'child'] },
            occurrence: { instructorId: 'coach' },
          });
        }
        batch.set(doc(firestore, 'bookings', 'foreign'), {
          party: { participantIds: ['stranger-child'] },
          occurrence: { instructorId: 'coach' },
        });
        // 25 own messages hide the message from the coach behind the first short window.
        const own = [...Array(25).keys()].map((i) => [`own-${i}`, account.uid, 10 + i] as const);
        for (const [id, senderId, second] of [['coach', 'coach-user', 1] as const, ...own]) {
          batch.set(doc(firestore, 'bookings', ids[0], 'verified_chat_messages', id), {
            text: id,
            senderId,
            timestamp: at(second),
          });
        }
        await batch.commit();
      });
    });

    /** The mark as it was calculated before: from the messages of a stream of each chat. */
    const latestFromMessages = (messages: ChatMessage[]) =>
      messages
        .filter((message) => message.senderId !== account.uid && !message.ownedByViewer)
        .reduce((latest, { timestamp }) => (timestamp > latest ? timestamp : latest), '');

    it('reports the same last message as separate streams, live and over one connection', async () => {
      await write(ids[1], 'reply', 'coach-user', 5);
      const latest = new Map<string, string>();
      const failed: string[] = [];
      const closedBefore = closedStreams;
      const threadIds = [...ids, 'lesson', 'foreign', 'deleted'];
      const stop = subscribeLatestChatMessages(
        threadIds,
        (id, value) => latest.set(id, value),
        (id) => failed.push(id)
      );
      stops.push(stop);
      await vi.waitFor(() => expect(latest.size + failed.length).toBe(threadIds.length), {
        timeout: 10_000,
      });
      expect(failed.sort()).toEqual(['deleted', 'foreign']);
      expect(latest.get(ids[0])).toBe(at(1));
      expect(latest.get(ids[1])).toBe(at(5));
      expect(latest.get(ids[2])).toBe('');

      for (const id of [ids[0], ids[1], ids[2], 'lesson']) {
        const separate = vi.fn();
        const stopSeparate = subscribeToChatMessages(id, separate);
        try {
          await vi.waitFor(() => expect(separate).toHaveBeenCalled(), { timeout: 5_000 });
          expect(latest.get(id)).toBe(latestFromMessages(separate.mock.lastCall![0]));
        } finally {
          stopSeparate();
        }
      }

      await write(ids[2], 'own', account.uid, 40);
      await write(ids[3], 'live', 'coach-user', 41);
      await vi.waitFor(() => expect(latest.get(ids[3])).toBe(at(41)));
      expect(latest.get(ids[2])).toBe('');
      await vi.waitFor(() => expect(closedStreams).toBe(closedBefore + 4));
      stops.pop()?.();
      await vi.waitFor(() => expect(closedStreams).toBe(closedBefore + 5));
    });

    it('brings full messages, ends a revoked chat alone and closes after the last one', async () => {
      const received = new Map<string, ChatMessage[]>();
      const failed: string[] = [];
      const closedBefore = closedStreams;
      stops.push(
        subscribeChatThreadsMessages(
          ['lesson', ids[1]],
          (id, messages) => received.set(id, messages),
          (id) => failed.push(id)
        )
      );
      await vi.waitFor(() => expect(received.size).toBe(2), { timeout: 5_000 });
      expect(received.get('lesson')?.map(({ id }) => id)).toEqual(['103', '104', ...archiveWindow]);

      const revoke = (guard: string) =>
        seedData(async (context) => {
          await deleteDoc(doc(context.firestore(), 'participant_management_active_owner', guard));
        });
      await revoke('child');
      await vi.waitFor(() => expect(failed).toEqual(['lesson']));
      await write('lesson', 'secret', 'coach-user', 50);
      await write(ids[1], 'visible', 'coach-user', 51);
      await vi.waitFor(() => expect(received.get(ids[1])?.[0]?.id).toBe('visible'));
      expect(received.get('lesson')?.some(({ id }) => id === 'secret')).toBe(false);
      expect(closedStreams).toBe(closedBefore);

      await revoke('second-child');
      await vi.waitFor(() => expect(failed).toEqual(['lesson', ids[1]]));
      await vi.waitFor(() => expect(closedStreams).toBe(closedBefore + 1));
    });

    it('ends a chat whose new access document is revoked while the chat is being checked', async () => {
      const remove = (guard: string) =>
        seedData(async (context) => {
          await deleteDoc(doc(context.firestore(), 'participant_management_active_owner', guard));
        });
      await seedData(async (context) => {
        await setDoc(doc(context.firestore(), 'bookings', 'both'), {
          party: { participantIds: ['child', 'second-child'] },
          occurrence: { instructorId: 'coach' },
        });
      });
      const latest = vi.fn();
      const failed: string[] = [];
      stops.push(subscribeLatestChatMessages(['both', ids[1]], latest, (id) => failed.push(id)));
      await vi.waitFor(() => expect(latest).toHaveBeenCalledTimes(2), { timeout: 5_000 });

      const db = getAdminFirestore();
      const runTransaction = db.runTransaction.bind(db);
      vi.mocked(db.runTransaction).mockImplementationOnce((async (
        ...args: Parameters<typeof runTransaction>
      ) => {
        const result = await runTransaction(...args);
        // `both` has just been allowed through `second-child`; the guard reports before it returns.
        await remove('second-child');
        await new Promise((resolve) => setTimeout(resolve, 500));
        return result;
      }) as typeof db.runTransaction);
      await remove('child');
      await vi.waitFor(() => expect(failed.sort()).toEqual(['both', ids[1]].sort()), {
        timeout: 5_000,
      });
    });

    it('reconnects after an outage of Auth instead of ending the chats', async () => {
      const latest = new Map<string, string>();
      const failed: string[] = [];
      const closedBefore = closedStreams;
      stops.push(
        subscribeLatestChatMessages(
          ids,
          (id, value) => latest.set(id, value),
          (id) => failed.push(id)
        )
      );
      await vi.waitFor(() => expect(latest.size).toBe(ids.length), { timeout: 10_000 });
      vi.mocked(getAuth(app).verifyIdToken).mockRejectedValueOnce(
        Object.assign(new Error('outage'), { code: 'auth/internal-error' })
      );
      await write(ids[3], 'live', 'coach-user', 60);
      await vi.waitFor(() => expect(latest.get(ids[3])).toBe(at(60)), { timeout: 10_000 });
      expect(failed).toEqual([]);
      expect(closedStreams).toBe(closedBefore + 1);
      // The reconnected stream must be observable by the teardown barrier.
      expect(listens.size).toBeGreaterThan(0);
    });

    it('ends every chat when the account is deactivated', async () => {
      const failed: string[] = [];
      const latest = vi.fn();
      stops.push(subscribeLatestChatMessages(ids, latest, (id) => failed.push(id)));
      await vi.waitFor(() => expect(latest).toHaveBeenCalledTimes(ids.length), {
        timeout: 10_000,
      });
      await seedData(async (context) => {
        await deleteDoc(doc(context.firestore(), 'users', account.uid));
      });
      await vi.waitFor(() => expect(failed.sort()).toEqual([...ids].sort()));
    });

    it('refuses invalid lists and counts every chat against the stream limit', async () => {
      const url = `http://127.0.0.1:${firebase.firebaseEmulatorConfig.ports.functions}${streamPath}`;
      const open = async (threadIds: string[], content = 'latest', user = account) => {
        const abort = new AbortController();
        const response = await fetch(
          `${url}?${new URLSearchParams({ threadIds: threadIds.join(','), content })}`,
          { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, signal: abort.signal }
        );
        abort.abort();
        return response.status;
      };
      const many = Array.from({ length: 51 }, (_, i) => `chat-${i}`);
      expect(await open(many)).toBe(403);
      expect(await open(['a', 'a'])).toBe(403);
      expect(await open(['a/b'])).toBe(403);
      expect(await open(['a'], 'everything')).toBe(403);
      expect(await open(many.slice(0, 50))).toBe(200);
      expect(await open(many.slice(0, 50))).toBe(200);
      expect(await open(['lesson'])).toBe(429);
      const openAlone = async () => {
        const abort = new AbortController();
        const response = await fetch(`${url}?threadId=lesson`, {
          headers: { Authorization: `Bearer ${await account.getIdToken()}` },
          signal: abort.signal,
        });
        try {
          // Headers precede the watches. Let the first snapshot arrive before disconnecting.
          if (response.ok) expect((await response.body!.getReader().read()).done).toBe(false);
          return response.status;
        } finally {
          abort.abort();
        }
      };
      // The background marks leave room for chats that are opened on their own.
      for (let opened = 0; opened < 20; opened += 1) expect(await openAlone()).toBe(200);
      // Then such a chat is told to wait, not that access is denied.
      expect(await openAlone()).toBe(429);
    });
  });
});
