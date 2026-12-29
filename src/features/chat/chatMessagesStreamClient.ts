import { app, auth, firebaseEmulatorConfig } from '../../infrastructure/firebase';
import type { ChatMessage } from '../../types';

type User = NonNullable<typeof auth.currentUser>;
type Observer = { publish(messages: ChatMessage[]): void; fail(): void };
const streams = new Map<
  string,
  {
    user: User;
    observers: Set<Observer>;
    stop(): void;
    messages?: ChatMessage[];
  }
>();

/** The server refuses a new stream until its one-minute window passes. */
const LIMITED_RETRY_MS = 60_000;

/**
 * Keeps one connection open until it is aborted, denied or the account changes. Resolves with
 * false when the server denied access or could not be reached.
 */
async function readStream(
  user: User,
  signal: AbortSignal,
  query: () => Record<string, string>,
  onData: (data: string) => void,
  onDisconnect?: () => void
): Promise<boolean> {
  let failures = 0;
  while (!signal.aborted && auth.currentUser === user) {
    let limited = false;
    try {
      const region = import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1';
      const base = firebaseEmulatorConfig.useEmulators
        ? `http://${firebaseEmulatorConfig.host}:${firebaseEmulatorConfig.ports.functions}/${app.options.projectId}/${region}/chatMessagesStream`
        : `https://${region}-${app.options.projectId}.cloudfunctions.net/chatMessagesStream`;
      const response = await fetch(`${base}?${new URLSearchParams(query())}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
        cache: 'no-store',
        signal,
      });
      if (response.status === 401 || response.status === 403) return false;
      limited = response.status === 429;
      if (!limited) {
        if (!response.ok || !response.body) throw new Error('Chat stream unavailable.');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let pending = '';
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          pending += decoder.decode(next.value, { stream: true });
          if (pending.length > 4 * 1024 * 1024) throw new Error('Chat stream exceeded its bound.');
          let end: number;
          while ((end = pending.indexOf('\n\n')) >= 0) {
            const event = pending.slice(0, end);
            pending = pending.slice(end + 2);
            if (event.startsWith('event: denied')) return false;
            const data = event.split('\n').find((line) => line.startsWith('data: '));
            if (data && !signal.aborted && auth.currentUser === user) {
              onData(data.slice(6));
              failures = 0;
            }
          }
        }
      }
    } catch {
      if (signal.aborted) break;
      failures++;
    }
    onDisconnect?.();
    if (failures > 3) return false;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(
        resolve,
        limited ? LIMITED_RETRY_MS : Math.min(2000, 250 * 2 ** failures)
      );
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }
  return signal.aborted || auth.currentUser === user;
}

/** Share the fallback stream across full-chat consumers of one thread. */
export function subscribeChatMessageStream(
  threadId: string,
  publish: Observer['publish'],
  fail: Observer['fail']
): () => void {
  const user = auth?.currentUser;
  if (!user) {
    fail();
    return () => undefined;
  }
  const key = `${user.uid}:${threadId}`;
  const observer = { publish, fail };
  let stream = streams.get(key);
  if (stream && stream.user !== user) {
    stream.stop();
    for (const observer of stream.observers) observer.fail();
    stream = undefined;
  }
  if (!stream) {
    const abort = new AbortController();
    const observers = new Set<Observer>();
    stream = { user, observers, stop: () => abort.abort() };
    streams.set(key, stream);
    const current = stream;
    void readStream(
      user,
      abort.signal,
      () => ({ threadId, includeArchivedHomework: 'true' }),
      (data) => {
        current.messages = JSON.parse(data) as ChatMessage[];
        for (const item of observers) item.publish(current.messages);
      },
      () => {
        current.messages = undefined;
      }
    ).then((open) => {
      if (!open) {
        current.messages = undefined;
        for (const item of observers) item.fail();
      }
      if (streams.get(key) === current) streams.delete(key);
    });
  }
  stream.observers.add(observer);
  if (stream.messages) publish(stream.messages);
  return () => {
    stream.observers.delete(observer);
    if (!stream.observers.size) {
      stream.stop();
      if (streams.get(key) === stream) streams.delete(key);
    }
  };
}

/** Chats in one connection, as the server allows. */
export const CHAT_STREAM_THREADS_LIMIT = 50;
type ThreadEvent<T> = { threadId: string } & (T | { denied: true });

/**
 * Follows many chats over one connection per `CHAT_STREAM_THREADS_LIMIT` chats. `latest` brings
 * only the time of the last message from somebody else, `messages` brings the messages.
 */
function subscribeChatThreads<T extends object>(
  threadIds: readonly string[],
  content: 'latest' | 'messages',
  publish: (threadId: string, value: T) => void,
  fail: (threadId: string) => void
): () => void {
  const user = auth?.currentUser;
  if (!user) {
    threadIds.forEach(fail);
    return () => undefined;
  }
  const abort = new AbortController();
  for (let offset = 0; offset < threadIds.length; offset += CHAT_STREAM_THREADS_LIMIT) {
    // A denied chat is not requested again after a reconnection.
    const open = new Set(threadIds.slice(offset, offset + CHAT_STREAM_THREADS_LIMIT));
    const part = new AbortController();
    abort.signal.addEventListener('abort', () => part.abort(), { once: true });
    void readStream(
      user,
      part.signal,
      () => ({ threadIds: [...open].join(','), content }),
      (data) => {
        const event = JSON.parse(data) as ThreadEvent<T>;
        if (!('denied' in event)) {
          publish(event.threadId, event);
          return;
        }
        open.delete(event.threadId);
        fail(event.threadId);
        if (open.size === 0) part.abort();
      }
    ).then((connected) => {
      if (!connected && !abort.signal.aborted) open.forEach(fail);
    });
  }
  return () => abort.abort();
}

/** When somebody else last wrote to each chat; an empty string when nobody did. */
export const subscribeLatestChatMessages = (
  threadIds: readonly string[],
  onLatest: (threadId: string, latestFromOthers: string) => void,
  onError: (threadId: string) => void
) =>
  subscribeChatThreads<{ latestFromOthers: string }>(
    threadIds,
    'latest',
    (threadId, event) => onLatest(threadId, event.latestFromOthers),
    onError
  );

export const subscribeChatThreadsMessages = (
  threadIds: readonly string[],
  onMessages: (threadId: string, messages: ChatMessage[]) => void,
  onError: (threadId: string) => void
) =>
  subscribeChatThreads<{ messages: ChatMessage[] }>(
    threadIds,
    'messages',
    (threadId, event) => onMessages(threadId, event.messages),
    onError
  );
