/** Chats in one homework request. */
export const HOMEWORK_THREADS_LIMIT = 20;

export const requestedThreads = (data: unknown): unknown =>
  data && typeof data === 'object' && 'threads' in data ? data.threads : undefined;

/** Every chat of a batch counts against the request limit as a request of its own. */
export function chatMessagesRequestCost(data: unknown): number {
  const threads = requestedThreads(data);
  return Array.isArray(threads) ? Math.min(Math.max(threads.length, 1), HOMEWORK_THREADS_LIMIT) : 1;
}
