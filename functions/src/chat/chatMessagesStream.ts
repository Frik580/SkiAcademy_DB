import { getAuth } from 'firebase-admin/auth';
import { HttpsError, type onRequest } from 'firebase-functions/v2/https';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { ZodError } from 'zod';
import { getOrInitApp } from '../adminApp';
import { getAdminFirestore } from '../adminFirestore';
import { admitRequest } from '../security/requestAdmission';
import { authorizeChatMedia } from './chatMediaAccess';
import { chatMessagesQuery, ChatMessagesInput, mergeChatMessages } from './chatMessagesRead';
import { LEGACY_CHAT_MESSAGES, VERIFIED_CHAT_MESSAGES } from './chatMessageCollections';
import { ChatThreadsStreamInput, streamChatThreads } from './chatThreadsStream';

const EXPIRED_TOKEN = 'auth/id-token-expired';
/** Final refusals. Anything else, `auth/internal-error` included, is an outage of the service. */
const DENIED: readonly unknown[] = [
  'unauthenticated',
  'permission-denied',
  'invalid-argument',
  'auth/argument-error',
  EXPIRED_TOKEN,
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found',
];
const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;
const isDenial = (error: unknown) => error instanceof ZodError || DENIED.includes(codeOf(error));

/** Only a denial is final; the client may repeat the request after a refusal or an outage. */
function refuse(res: Parameters<Parameters<typeof onRequest>[0]>[1], error: unknown): void {
  const denied = isDenial(error);
  res
    .status(denied ? 403 : codeOf(error) === 'resource-exhausted' ? 429 : 503)
    .json({ error: denied ? 'Chat access denied.' : 'Chat is unavailable.' });
}

/** Streams of one account in a minute; a stream of several chats counts as that many. */
const STREAMS_PER_MINUTE = 120;
/** Unread marks in the background leave the rest for a chat that the person opens. */
const SHARED_STREAMS_PER_MINUTE = 100;

/** One stream for several chats, so a screen does not hold a connection per lesson. */
const handleChatThreadsStream: Parameters<typeof onRequest>[0] = async (req, res) => {
  try {
    const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') ?? '');
    if (!bearer) throw new HttpsError('unauthenticated', 'Authentication required.');
    const input = ChatThreadsStreamInput.parse({
      threadIds: req.query.threadIds,
      content: req.query.content,
    });
    const verify = () => getAuth(getOrInitApp()).verifyIdToken(bearer[1], true);
    const identity = await verify();
    const db = getAdminFirestore();
    // Every chat still counts against the limit as a stream of its own.
    await admitRequest(
      db,
      `chat_stream_${identity.uid}`,
      SHARED_STREAMS_PER_MINUTE,
      undefined,
      undefined,
      input.threadIds.length
    );
    await streamChatThreads(
      res,
      db,
      identity,
      input,
      verify,
      // A token that expired in an open stream is replaced when the client reconnects.
      (error) => codeOf(error) !== EXPIRED_TOKEN && isDenial(error)
    );
  } catch (error) {
    refuse(res, error);
  }
};

/** Bounded message subscriptions and exact authority dependencies, without polling. */
export const handleChatMessagesStream: Parameters<typeof onRequest>[0] = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') {
    res.status(405).end();
    return;
  }
  if (req.query.threadIds !== undefined) {
    await handleChatThreadsStream(req, res);
    return;
  }
  const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') ?? '');
  try {
    if (!bearer) throw new HttpsError('unauthenticated', 'Authentication required.');
    const input = ChatMessagesInput.parse({
      threadId: req.query.threadId,
      includeArchivedHomework: req.query.includeArchivedHomework === 'true',
    });
    const identity = await getAuth(getOrInitApp()).verifyIdToken(bearer[1], true);
    const db = getAdminFirestore();
    await admitRequest(db, `chat_stream_${identity.uid}`, STREAMS_PER_MINUTE);
    const path = `chat/${input.threadId}/authorization`;
    await authorizeChatMedia(db, identity.uid, path, undefined, undefined, identity, true);
    if (res.destroyed) return;
    res.set('Content-Type', 'text/event-stream');
    res.flushHeaders();
    let closed = false;
    let running = false;
    let pending = false;
    let previous = '';
    const stops = new Map<string, () => void>();
    const messages = new Map<string, readonly QueryDocumentSnapshot[]>();
    const sources = [VERIFIED_CHAT_MESSAGES, LEGACY_CHAT_MESSAGES] as const;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      for (const stop of stops.values()) stop();
      res.end();
    };
    const timer = setTimeout(close, 110000);
    timer.unref();
    res.on('close', close);
    const refresh = async () => {
      if (closed || messages.size !== sources.length) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        const currentIdentity = await getAuth(getOrInitApp()).verifyIdToken(bearer[1], true);
        const dependencies = new Set<string>();
        await authorizeChatMedia(
          db,
          identity.uid,
          path,
          (name) => dependencies.add(name),
          undefined,
          currentIdentity,
          true
        );
        if (closed) return;
        const result = mergeChatMessages(
          input.threadId,
          identity.uid,
          input.take,
          input.includeArchivedHomework,
          messages.get(VERIFIED_CHAT_MESSAGES)!,
          messages.get(LEGACY_CHAT_MESSAGES)!
        );
        const serialized = JSON.stringify(result.messages);
        if (serialized !== previous) {
          res.write(`data: ${serialized}\n\n`);
          previous = serialized;
        }
        for (const [name, stop] of stops) {
          if (!sources.some((source) => source === name) && !dependencies.has(name)) {
            stop();
            stops.delete(name);
          }
        }
        for (const name of dependencies) {
          if (!stops.has(name))
            stops.set(
              name,
              db.doc(name).onSnapshot(() => {
                void refresh();
              }, deny)
            );
        }
      } catch {
        deny();
      } finally {
        running = false;
        if (pending && !closed) {
          pending = false;
          void refresh();
        }
      }
    };
    const deny = () => {
      if (!closed) res.write('event: denied\ndata: {}\n\n');
      close();
    };
    for (const source of sources) {
      stops.set(
        source,
        chatMessagesQuery(db, input, source).onSnapshot((snapshot) => {
          messages.set(source, snapshot.docs);
          void refresh();
        }, deny)
      );
    }
  } catch (error) {
    refuse(res, error);
  }
};
