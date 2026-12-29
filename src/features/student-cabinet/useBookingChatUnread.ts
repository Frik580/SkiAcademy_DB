import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getChatLastReadAt, markChatReadAt, seedChatReadAt } from '../../domain/chat';
import { getCourseChatThreadIds, resolveChatId, type CourseChatBooking } from '../../domain/chat';
import { subscribeLatestChatMessages } from '../chat';

type WatchPlan = {
  bookingId: string;
  primaryChatId: string;
  threadIds: string[];
};

/** ISO times compare as text; an empty string means that nobody else has written. */
function latestFromOthersForPlan(plan: WatchPlan, latestByThread: Map<string, string>): string {
  return plan.threadIds.reduce((latest, threadId) => {
    const own = latestByThread.get(threadId) ?? '';
    return own > latest ? own : latest;
  }, '');
}

function buildWatchPlanKey(bookings: CourseChatBooking[]): string {
  return bookings
    .filter((b) => b.status !== 'cancelled')
    .map((b) => `${b.id}:${b.status}:${resolveChatId(b)}:${getCourseChatThreadIds(b).join(',')}`)
    .sort()
    .join(';');
}

function unreadMapsEqual(prev: Record<string, boolean>, next: Record<string, boolean>): boolean {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    if ((prev[key] ?? false) !== (next[key] ?? false)) return false;
  }
  return true;
}

export function useBookingChatUnread(
  currentUserId: string | undefined,
  bookings: CourseChatBooking[]
) {
  const [latestByThread, setLatestByThread] = useState<Map<string, string>>(new Map());
  const [unreadByChatId, setUnreadByChatId] = useState<Record<string, boolean>>({});
  const seededChatsRef = useRef<Set<string>>(new Set());
  const loadedThreadsRef = useRef<Set<string>>(new Set());

  const watchPlanKey = buildWatchPlanKey(bookings);

  const watchPlan = useMemo<WatchPlan[]>(() => {
    return bookings
      .filter((b) => b.status !== 'cancelled')
      .map((b) => ({
        bookingId: b.id,
        primaryChatId: resolveChatId(b),
        threadIds: getCourseChatThreadIds(b),
      }));
  }, [watchPlanKey]);

  const threadKey = useMemo(() => {
    const ids = new Set<string>();
    watchPlan.forEach((plan) => plan.threadIds.forEach((id) => ids.add(id)));
    return [...ids].sort().join(',');
  }, [watchPlan]);

  useEffect(() => {
    if (!currentUserId || !threadKey) {
      setLatestByThread(new Map());
      loadedThreadsRef.current = new Set();
      return;
    }

    loadedThreadsRef.current = new Set();
    const threadIds = threadKey.split(',');
    const localMap = new Map<string, string>();
    const update = (threadId: string, latestFromOthers: string) => {
      localMap.set(threadId, latestFromOthers);
      loadedThreadsRef.current.add(threadId);
      setLatestByThread(new Map(localMap));
    };

    // The marks need only the time of the last message; the messages load when a chat opens.
    return subscribeLatestChatMessages(threadIds, update, (threadId) => update(threadId, ''));
  }, [currentUserId, threadKey]);

  useEffect(() => {
    if (!currentUserId) {
      setUnreadByChatId({});
      return;
    }

    const next: Record<string, boolean> = {};

    for (const plan of watchPlan) {
      const latestFromOthers = latestFromOthersForPlan(plan, latestByThread);
      const seedKey = `${currentUserId}:${plan.primaryChatId}`;
      const allThreadsLoaded = plan.threadIds.every((id) => loadedThreadsRef.current.has(id));

      if (
        allThreadsLoaded &&
        !getChatLastReadAt(currentUserId, plan.primaryChatId) &&
        !seededChatsRef.current.has(seedKey)
      ) {
        seedChatReadAt(
          currentUserId,
          plan.primaryChatId,
          latestFromOthers || new Date().toISOString()
        );
        seededChatsRef.current.add(seedKey);
      }

      const lastRead = getChatLastReadAt(currentUserId, plan.primaryChatId);
      const unread = latestFromOthers > lastRead;
      next[plan.primaryChatId] = unread;
      if (plan.bookingId !== plan.primaryChatId) {
        next[plan.bookingId] = unread;
      }
    }

    setUnreadByChatId((prev) => (unreadMapsEqual(prev, next) ? prev : next));
  }, [currentUserId, watchPlan, latestByThread]);

  const markBookingChatRead = useCallback(
    (booking: CourseChatBooking) => {
      if (!currentUserId) return;
      const chatId = resolveChatId(booking);
      markChatReadAt(currentUserId, chatId);
      seededChatsRef.current.add(`${currentUserId}:${chatId}`);
      setUnreadByChatId((prev) => {
        const keysToClear = new Set<string>([chatId, booking.id]);
        let changed = false;
        const next = { ...prev };
        for (const key of keysToClear) {
          if (next[key]) {
            next[key] = false;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [currentUserId]
  );

  const hasUnreadChat = useCallback(
    (bookingOrId: string | CourseChatBooking) => {
      if (typeof bookingOrId === 'string') {
        return unreadByChatId[bookingOrId] ?? false;
      }
      const chatId = resolveChatId(bookingOrId);
      return unreadByChatId[chatId] ?? unreadByChatId[bookingOrId.id] ?? false;
    },
    [unreadByChatId]
  );

  return { hasUnreadChat, markBookingChatRead };
}
