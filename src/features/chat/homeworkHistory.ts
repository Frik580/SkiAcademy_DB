import type { ChatMessage } from '../../types';
import { callFunction } from '../../lib/functions/functionsClient';

export const HOMEWORK_PAGE_SIZE = 20;
export type HomeworkCursor = { timestamp: string; id: string; source?: string };
export type HomeworkPage = {
  messages: ChatMessage[];
  cursor: HomeworkCursor | null;
  hasMore: boolean;
};

/** Chats in one request, as the server allows. */
export const HOMEWORK_THREADS_LIMIT = 20;
export type HomeworkPageRequest = {
  threadId: string;
  cursor: HomeworkCursor | null;
  pageSize: number;
};
type HomeworkThreadsResponse = {
  threads: ({ threadId: string } & (HomeworkPage | { denied: true }))[];
};

const readOptions = () => ({
  idempotencyKey: `read:chat-homework:${Date.now()}`,
  maxAttempts: 1,
});

/** Homework pages only read homework records. */
async function getHomeworkPage({
  threadId,
  cursor,
  pageSize,
}: HomeworkPageRequest): Promise<HomeworkPage> {
  return callFunction(
    'queryChatMessages',
    { threadId, take: pageSize, homeworkOnly: true, includeArchivedHomework: true, ...(cursor ? { cursor } : {}) },
    readOptions()
  );
}

/** One result per chat, in order; a request that fails as a whole rejects. */
export async function getHomeworkPages(
  requests: readonly HomeworkPageRequest[]
): Promise<PromiseSettledResult<HomeworkPage>[]> {
  if (requests.length === 1) return Promise.allSettled([getHomeworkPage(requests[0])]);
  const { threads } = await callFunction<unknown, HomeworkThreadsResponse>(
    'queryChatMessages',
    {
      threads: requests.map(({ threadId, cursor, pageSize }) => ({
        threadId,
        take: pageSize,
        ...(cursor ? { cursor } : {}),
      })),
      homeworkOnly: true,
      includeArchivedHomework: true,
    },
    readOptions()
  );
  const pages = new Map(threads.map((thread) => [thread.threadId, thread]));
  return requests.map(({ threadId }) => {
    const page = pages.get(threadId);
    if (!page) throw new Error('Incomplete homework response');
    return 'denied' in page
      ? { status: 'rejected', reason: { code: 'permission-denied' } }
      : { status: 'fulfilled', value: page };
  });
}

export type HomeworkHistoryMessage = ChatMessage & { threadId: string };
type ThreadState = {
  id: string;
  cursor: HomeworkCursor | null;
  buffer: ChatMessage[];
  hasMore: boolean;
};

export const compareHomework = (a: HomeworkHistoryMessage, b: HomeworkHistoryMessage) =>
  compareString(b.timestamp, a.timestamp) ||
  compareString(b.threadId, a.threadId) ||
  compareString(b.id, a.id);

function compareString(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Share permits across surfaces/generations so
// a replacement Participant session waits for old in-flight reads to settle.
let activeReads = 0;
const readWaiters: (() => void)[] = [];
async function withReadPermit<T>(isActive: () => boolean, read: () => Promise<T>): Promise<T> {
  await new Promise<void>((resolve) => {
    const acquire = () => {
      activeReads++;
      resolve();
    };
    if (activeReads < 4) acquire();
    else readWaiters.push(acquire);
  });
  try {
    if (!isActive()) throw new Error('Homework history request cancelled');
    return await read();
  } finally {
    activeReads--;
    readWaiters.shift()?.();
  }
}

/** K-way merge: do not reveal an older message while another thread has an unread newer head. */
export function createHomeworkHistory(
  threadIds: string[],
  readPages = getHomeworkPages,
  onDenied?: (threadId: string) => void
) {
  const denied = new Set<string>();
  let threads: ThreadState[] = [...new Set(threadIds)]
    .sort()
    .map((id) => ({ id, cursor: null, buffer: [], hasMore: true }));
  return {
    async next(isActive: () => boolean = () => true) {
      // Commit cursors only on success so a failed request can be retried without gaps.
      const draft = threads.map((thread) => ({ ...thread, buffer: [...thread.buffer] }));
      const messages: HomeworkHistoryMessage[] = [];
      while (messages.length < HOMEWORK_PAGE_SIZE) {
        if (!isActive()) throw new Error('Homework history request cancelled');
        const empty = draft.filter((thread) => !thread.buffer.length && thread.hasMore);
        // Bound simultaneous reads even when the selected instructor has many lesson chats.
        for (let offset = 0; offset < empty.length; offset += HOMEWORK_THREADS_LIMIT) {
          if (!isActive()) throw new Error('Homework history request cancelled');
          const batch = empty.slice(offset, offset + HOMEWORK_THREADS_LIMIT);
          const results = await withReadPermit(isActive, () =>
            readPages(
              // Only discover the head of each source; refill consumed streams in bounded pages.
              batch.map(({ id, cursor }) => ({
                threadId: id,
                cursor,
                pageSize: cursor ? HOMEWORK_PAGE_SIZE : 1,
              }))
            )
          );
          if (!isActive()) throw new Error('Homework history request cancelled');
          const failures: PromiseRejectedResult[] = [];
          results.forEach((result, index) => {
            const thread = batch[index];
            if (result.status === 'fulfilled') {
              thread.buffer = result.value.messages;
              thread.cursor = result.value.cursor;
              thread.hasMore = result.value.hasMore;
              return;
            }
            // A revoked/deleted chat must not prevent access to the other authorized chats.
            const code = (result.reason as { code?: string })?.code;
            if (code !== 'permission-denied' && code !== 'functions/permission-denied') {
              failures.push(result);
              return;
            }
            denied.add(thread.id);
            // Revocation survives a concurrent network failure and cursor rollback.
            const original = threads.find((item) => item.id === thread.id)!;
            original.hasMore = false;
            original.buffer = [];
            thread.hasMore = false;
            thread.buffer = [];
            onDenied?.(thread.id);
          });
          // Expired authentication invalidates all loaded history, even when
          // another source fails with a retryable network error in the same batch.
          const failed =
            failures.find(({ reason }) => {
              const code = (reason as { code?: string })?.code;
              return code === 'unauthenticated' || code === 'functions/unauthenticated';
            }) ?? failures[0];
          if (failed) throw failed.reason;
        }
        const heads = draft
          .flatMap((thread) =>
            thread.buffer.length ? [{ ...thread.buffer[0], threadId: thread.id }] : []
          )
          .sort(compareHomework);
        const head = heads[0];
        if (!head) break;
        messages.push(head);
        draft.find((thread) => thread.id === head.threadId)!.buffer.shift();
      }
      if (!isActive()) throw new Error('Homework history request cancelled');
      threads = draft;
      return {
        messages: messages.filter((message) => !denied.has(message.threadId)),
        hasMore: threads.some((thread) => thread.buffer.length || thread.hasMore),
      };
    },
  };
}
