import type { Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { DocumentSnapshot, Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import { authorizeChatThreads } from './chatMediaAccess';
import { chatMessagesQuery, ChatMessagesInput, mergeChatMessages } from './chatMessagesRead';
import { LEGACY_CHAT_MESSAGES, VERIFIED_CHAT_MESSAGES } from './chatMessageCollections';

/** Chats in one stream. */
export const CHAT_STREAM_THREADS_LIMIT = 50;
/** Enough to find a message from somebody else in an ordinary conversation. */
const RECENT_MESSAGES = 20;

export const ChatThreadsStreamInput = z.object({
  threadIds: z
    .string()
    .transform((value) => value.split(','))
    .pipe(
      z
        .array(ChatMessagesInput.shape.threadId)
        .min(1)
        .max(CHAT_STREAM_THREADS_LIMIT)
        .refine((ids) => new Set(ids).size === ids.length)
    ),
  /** `latest` carries no message content: only when somebody else wrote last. */
  content: z.enum(['latest', 'messages']),
});

const versionOf = (document: DocumentSnapshot) => document.updateTime?.valueOf() ?? null;

/** Follows the messages of one chat, the same window as the stream of a single chat. */
function watchChat(
  db: Firestore,
  uid: string,
  threadId: string,
  content: 'latest' | 'messages',
  publish: (payload: string) => void,
  fail: () => void
): () => void {
  const input = ChatMessagesInput.parse({ threadId, includeArchivedHomework: true });
  const stops: (() => void)[] = [];
  const documents = new Map<string, readonly QueryDocumentSnapshot[]>();
  const watchWindow = () => {
    for (const source of [VERIFIED_CHAT_MESSAGES, LEGACY_CHAT_MESSAGES] as const) {
      stops.push(
        chatMessagesQuery(db, input, source).onSnapshot((snapshot) => {
          documents.set(source, snapshot.docs);
          const verified = documents.get(VERIFIED_CHAT_MESSAGES);
          const archived = documents.get(LEGACY_CHAT_MESSAGES);
          if (!verified || !archived) return;
          const { messages } = mergeChatMessages(
            threadId,
            uid,
            input.take,
            true,
            verified,
            archived
          );
          publish(
            JSON.stringify(
              content === 'messages'
                ? { threadId, messages }
                : { threadId, latestFromOthers: latestFromOthers(uid, messages) }
            )
          );
        }, fail)
      );
    }
  };
  if (content === 'messages') watchWindow();
  else {
    // Verified messages are newer than the archive, so one of them usually answers alone.
    const stopRecent = chatMessagesQuery(
      db,
      { ...input, take: RECENT_MESSAGES },
      VERIFIED_CHAT_MESSAGES
    ).onSnapshot((snapshot) => {
      const latest = snapshot.docs.find(
        (message) => message.get('senderId') !== uid && typeof message.get('timestamp') === 'string'
      );
      if (latest) {
        publish(JSON.stringify({ threadId, latestFromOthers: latest.get('timestamp') }));
        return;
      }
      stopRecent();
      watchWindow();
    }, fail);
    stops.push(stopRecent);
  }
  return () => stops.forEach((stop) => stop());
}

function latestFromOthers(uid: string, messages: readonly Record<string, unknown>[]): string {
  let latest = '';
  for (const { senderId, ownedByViewer, timestamp } of messages) {
    if (senderId === uid || ownedByViewer || typeof timestamp !== 'string') continue;
    if (timestamp > latest) latest = timestamp;
  }
  return latest;
}

type StreamedChat = {
  /** Versions of the documents that the last decision about this chat was based on. */
  dependencies: Map<string, number | string | null>;
  payload?: string;
  sent?: string;
  stop: () => void;
};

/**
 * Several chats in one connection. Every chat keeps its own access: a message leaves only after
 * a fresh check of its chat, and a denied chat ends alone. `verify` re-reads the caller's token.
 */
export async function streamChatThreads(
  res: Response,
  db: Firestore,
  identity: DecodedIdToken,
  { threadIds, content }: z.output<typeof ChatThreadsStreamInput>,
  verify: () => Promise<DecodedIdToken>,
  isDenial: (error: unknown) => boolean
): Promise<void> {
  const uid = identity.uid;
  const chats = new Map<string, StreamedChat>();
  const guards = new Map<string, () => void>();
  const changed = new Set<string>();
  /** What the guards reported while a check was running. */
  const reported = new Map<string, number | string | null>();
  let closed = false;
  let running = false;

  const check = async (ids: readonly string[], token: DecodedIdToken) => {
    const dependencies = new Map(ids.map((id) => [id, new Map<string, number | string | null>()]));
    const allowed = await authorizeChatThreads(db, uid, ids, token, (id, document) =>
      dependencies.get(id)!.set(document.ref.path, versionOf(document))
    );
    return { allowed, dependencies };
  };
  const initial = await check(threadIds, identity);
  if (res.destroyed) return;
  res.set('Content-Type', 'text/event-stream');
  res.flushHeaders();

  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    for (const { stop } of chats.values()) stop();
    for (const stop of guards.values()) stop();
    res.end();
  };
  const timer = setTimeout(close, 110_000);
  timer.unref();
  res.on('close', close);

  const deny = (threadId: string) => {
    chats.get(threadId)?.stop();
    chats.delete(threadId);
    res.write(`data: ${JSON.stringify({ threadId, denied: true })}\n\n`);
  };
  /** Follow exactly the documents that the current decisions depend on. */
  const watchDependencies = () => {
    const needed = new Set([...chats.values()].flatMap((chat) => [...chat.dependencies.keys()]));
    for (const [name, stop] of guards) {
      if (needed.has(name)) continue;
      stop();
      guards.delete(name);
    }
    for (const name of needed) {
      if (guards.has(name)) continue;
      guards.set(
        name,
        db.doc(name).onSnapshot((document) => {
          const version = versionOf(document);
          if (running) reported.set(name, version);
          for (const [threadId, { dependencies }] of chats) {
            if (dependencies.has(name) && dependencies.get(name) !== version) changed.add(threadId);
          }
          void refresh();
        }, close)
      );
    }
  };
  const refresh = async () => {
    if (closed || running) return;
    running = true;
    try {
      while (!closed && changed.size > 0) {
        const ids = [...changed].filter((id) => chats.has(id));
        changed.clear();
        reported.clear();
        if (ids.length === 0) break;
        const { allowed, dependencies } = await check(ids, await verify());
        if (closed) return;
        for (const threadId of ids) {
          const chat = chats.get(threadId)!;
          if (!allowed.has(threadId)) {
            deny(threadId);
            continue;
          }
          chat.dependencies = dependencies.get(threadId)!;
          // The guard of a document that this chat did not depend on before could not mark it.
          for (const [name, version] of chat.dependencies) {
            if (reported.has(name) && reported.get(name) !== version) changed.add(threadId);
          }
          if (chat.payload !== undefined && chat.payload !== chat.sent) {
            res.write(`data: ${chat.payload}\n\n`);
            chat.sent = chat.payload;
          }
        }
        watchDependencies();
      }
      if (chats.size === 0) close();
    } catch (error) {
      // An outage is not a revocation: the client reconnects and passes the full check again.
      if (!closed && isDenial(error)) res.write('event: denied\ndata: {}\n\n');
      close();
    } finally {
      running = false;
    }
  };

  for (const threadId of threadIds) {
    if (!initial.allowed.has(threadId)) {
      deny(threadId);
      continue;
    }
    const chat: StreamedChat = {
      dependencies: initial.dependencies.get(threadId)!,
      stop: () => undefined,
    };
    chats.set(threadId, chat);
    chat.stop = watchChat(
      db,
      uid,
      threadId,
      content,
      (payload) => {
        if (closed || !chats.has(threadId)) return;
        chat.payload = payload;
        if (payload === chat.sent) return;
        changed.add(threadId);
        void refresh();
      },
      close
    );
  }
  if (chats.size === 0) close();
  else watchDependencies();
}
