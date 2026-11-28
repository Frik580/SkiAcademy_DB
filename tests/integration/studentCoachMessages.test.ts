import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { deleteDoc, doc, setDoc, writeBatch } from 'firebase/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const firebase = vi.hoisted(() => ({
  app: { options: { projectId: '' } },
  auth: { currentUser: null as { uid: string; getIdToken: () => Promise<string> } | null },
  firebaseEmulatorConfig: { useEmulators: true, host: '127.0.0.1', ports: { functions: 0 } },
}));
vi.mock('../../src/infrastructure/firebase', () => firebase);
import { subscribeToChatMessages } from '../../src/features/chat/chatService';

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

describe('coach/full-chat SSE over Auth and Firestore emulators', () => {
  let app: ReturnType<typeof initializeApp>;
  let server: Server;
  let account: Awaited<ReturnType<typeof createAuthEmulatorUser>>;
  let stranger: typeof account;
  let closedStreams = 0;
  const stops: (() => void)[] = [];
  const streamPath = `/${PROJECT_ID}/us-central1/chatMessagesStream`;

  beforeAll(async () => {
    const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    if (!authHost || !/^(127\.0\.0\.1|localhost):\d+$/.test(authHost)) {
      throw new Error('Local Firebase Auth emulator required');
    }
    if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
    await setupIntegrationTestEnvironment();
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
      response.once('close', () => {
        if (response.getHeader('Content-Type') === 'text/event-stream') closedStreams++;
      });
      void handleChatMessagesStream(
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
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, firebase.firebaseEmulatorConfig.host, resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('SSE listener has no TCP port');
    firebase.app.options.projectId = PROJECT_ID;
    firebase.firebaseEmulatorConfig.ports.functions = address.port;
  });

  beforeEach(async () => {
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

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    firebase.auth.currentUser = null;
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
});
