import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getChatLastReadAt, markChatReadAt } from '../../src/domain/chat';
import type { CourseChatBooking } from '../../src/domain/chat';
import { useBookingChatUnread } from '../../src/features/student-cabinet/useBookingChatUnread';

const stream = vi.hoisted(() => ({
  subscribe: vi.fn(),
  stop: vi.fn(),
  latest: (_threadId: string, _latest: string) => undefined as void,
  fail: (_threadId: string) => undefined as void,
}));
vi.mock('../../src/features/chat', () => ({
  subscribeLatestChatMessages: (
    threadIds: string[],
    latest: typeof stream.latest,
    fail: typeof stream.fail
  ) => {
    stream.subscribe(threadIds);
    stream.latest = latest;
    stream.fail = fail;
    return stream.stop;
  },
}));

const lesson = (id: string, status = 'confirmed') => ({ id, status }) as CourseChatBooking;
const lessons = Array.from({ length: 24 }, (_, i) => lesson(`lesson-${i}`));
const read = '2026-12-01T10:00:00.000Z';
const later = '2026-12-01T10:00:01.000Z';

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(cleanup);

it('follows all lessons with one subscription and marks only the chats with newer messages', () => {
  lessons.forEach(({ id }) => markChatReadAt('account', id, read));
  const { result, unmount } = renderHook(() =>
    useBookingChatUnread('account', [...lessons, lesson('cancelled', 'cancelled')])
  );
  expect(stream.subscribe).toHaveBeenCalledOnce();
  expect(stream.subscribe.mock.calls[0][0]).toEqual(lessons.map(({ id }) => id).sort());

  act(() => {
    stream.latest('lesson-0', later);
    stream.latest('lesson-1', read);
    stream.latest('lesson-2', '');
  });
  expect(['lesson-0', 'lesson-1', 'lesson-2'].map(result.current.hasUnreadChat)).toEqual([
    true,
    false,
    false,
  ]);

  // A new message changes the mark without a reload, opening the chat clears it.
  act(() => stream.latest('lesson-1', later));
  expect(result.current.hasUnreadChat('lesson-1')).toBe(true);
  act(() => result.current.markBookingChatRead(lesson('lesson-1')));
  expect(result.current.hasUnreadChat('lesson-1')).toBe(false);
  act(() => stream.latest('lesson-2', ''));
  expect(result.current.hasUnreadChat('lesson-1')).toBe(false);
  expect(stream.subscribe).toHaveBeenCalledOnce();
  unmount();
  expect(stream.stop).toHaveBeenCalledOnce();
});

it('treats the first known state as read and shows only what comes after it', () => {
  const { result } = renderHook(() => useBookingChatUnread('account', [lesson('lesson-0')]));
  expect(getChatLastReadAt('account', 'lesson-0')).toBe('');
  act(() => stream.latest('lesson-0', read));
  expect(getChatLastReadAt('account', 'lesson-0')).toBe(read);
  expect(result.current.hasUnreadChat('lesson-0')).toBe(false);
  act(() => stream.latest('lesson-0', later));
  expect(result.current.hasUnreadChat('lesson-0')).toBe(true);
});

it('removes the mark of a chat that is no longer available and keeps the others', () => {
  lessons.forEach(({ id }) => markChatReadAt('account', id, read));
  const { result } = renderHook(() => useBookingChatUnread('account', lessons));
  act(() => {
    stream.latest('lesson-0', later);
    stream.latest('lesson-1', later);
  });
  act(() => stream.fail('lesson-0'));
  expect(result.current.hasUnreadChat('lesson-0')).toBe(false);
  expect(result.current.hasUnreadChat('lesson-1')).toBe(true);
});
