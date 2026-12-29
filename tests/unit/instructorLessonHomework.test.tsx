import { translations } from '../../src/lib/i18n/translations';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../src/app/providers/LanguageContext';
import { InstructorHomeworkSection } from '../../src/features/instructor-workspace/components/InstructorHomeworkSection';
import type { HomeworkPage } from '../../src/features/chat/homeworkHistory';
import { useAuthStore } from '../../src/features/auth/authStore';
import type { User } from 'firebase/auth';
import type { ChatMessage } from '../../src/types';

const mocks = vi.hoisted(() => ({ getDocs: vi.fn(), media: vi.fn(), callFunction: vi.fn() }));
vi.mock('../../src/lib/functions/functionsClient', () => ({ callFunction: mocks.callFunction }));
vi.mock('../../src/infrastructure/firebase', async (original) => ({
  ...(await original<object>()),
  getDocs: mocks.getDocs,
}));
vi.mock('../../src/features/bookings/components/booking_chat/ChatMedia', () => ({
  ChatMedia: (props: { name: string }) => {
    mocks.media(props);
    return <span>{props.name}</span>;
  },
}));
const item = (id: string, targets?: string[]): ChatMessage => ({
  id,
  bookingId: 'untrusted',
  timestamp: `2026-11-07T10:${id.padStart(2, '0')}:00.000Z`,
  senderId: 'sender',
  senderName: '',
  senderAvatar: '',
  text: `Homework ${id}\nComment`,
  isHomework: true,
  homeworkForParticipantIds: targets,
});
function respond(messages: ChatMessage[], hasMore = false): HomeworkPage {
  const last = messages.at(-1);
  return {
    messages,
    cursor: last
      ? {
          id: last.id,
          timestamp: last.timestamp,
          source: last.archived ? 'messages' : 'verified_chat_messages',
        }
      : null,
    hasMore,
  };
}
type BatchInput = { threads: { threadId: string }[] };
function mockFirstHistoryPage() {
  const first = Array.from({ length: 21 }, (_, i) => item(String(40 - i)));
  mocks.callFunction
    .mockResolvedValueOnce(respond(first.slice(0, 1), true))
    .mockResolvedValueOnce(respond(first.slice(1), true));
  return first;
}
const source = (threadId = 'lesson') => ({ threadId, participantIds: ['a', 'b'], label: threadId });
function view(participantId = 'a', bookingId = 'lesson', sources = [source()]) {
  return (
    <LanguageProvider>
      <InstructorHomeworkSection
        participantId={participantId}
        bookingId={bookingId}
        sources={sources}
      />
    </LanguageProvider>
  );
}
const expand = () =>
  fireEvent.click(screen.getByRole('button', { name: /^(Homework|Домашние задания)$/ }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.callFunction.mockReset();
  localStorage.setItem('alpine_glide_lang', 'en');
  useAuthStore.setState({ firebaseUser: { uid: 'coach' } as User, authGeneration: 1 });
  mocks.callFunction.mockResolvedValue(respond([]));
});
afterEach(cleanup);

it('does not read before expansion or after unmount; renders audience, metadata, text and safe attachments', async () => {
  mocks.callFunction.mockResolvedValueOnce(
    respond(
      [
        {
          ...item('03', ['a']),
          senderName: 'Confirmed coach',
          senderRole: 'instructor',
          attachmentType: 'image',
          attachmentUrl: 'chat-media:chat/lesson/photo.jpg',
          attachmentName: 'Photo',
        },
      ],
      true
    )
  );
  mocks.callFunction.mockResolvedValueOnce(
    respond([
      item('02', ['b']),
      item('01'),
      { ...item('00'), attachmentType: 'link', attachmentUrl: 'javascript:alert(1)' },
    ])
  );
  const mounted = render(view());
  expect(mocks.callFunction).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Homework' })).toHaveAttribute(
    'aria-expanded',
    'false'
  );
  expand();
  await screen.findByText(/Homework 03/);
  expect(screen.queryByText(/Homework 02/)).toBeNull();
  expect(screen.getByText(/Homework 01/)).toHaveClass('whitespace-pre-wrap');
  expect(screen.getByText(/Sender name in message: Confirmed coach/)).toBeTruthy();
  expect(screen.getAllByText(/Author unknown/).length).toBeGreaterThan(0);
  expect(screen.queryByRole('link')).toBeNull();
  expect(mocks.media).toHaveBeenCalled();
  expect(mocks.callFunction).toHaveBeenNthCalledWith(
    1,
    'queryChatMessages',
    { threadId: 'lesson', take: 1, homeworkOnly: true, includeArchivedHomework: true },
    { idempotencyKey: expect.any(String), maxAttempts: 1 }
  );
  expect(mocks.callFunction).toHaveBeenCalledTimes(2);
  let finish!: (page: HomeworkPage) => void;
  mocks.callFunction.mockImplementationOnce(
    () =>
      new Promise<HomeworkPage>((resolve) => {
        finish = resolve;
      })
  );
  expand();
  expand();
  await waitFor(() => expect(mocks.callFunction).toHaveBeenCalledTimes(3));
  mounted.unmount();
  await act(async () => finish(respond([item('04')], true)));
  expect(mocks.callFunction).toHaveBeenCalledTimes(3);
});

it('paginates in stable order, deduplicates, blocks concurrent loads and preserves data on retry', async () => {
  const first = mockFirstHistoryPage();
  mocks.callFunction
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(respond([first[20], item('19')]));
  render(view());
  expand();
  await screen.findByText(/Homework 40/);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByText(/Homework 40/)).toBeTruthy();
  const retry = screen.getByRole('button', { name: 'Retry' });
  fireEvent.click(retry);
  fireEvent.click(retry);
  await screen.findByText(/Homework 19/);
  expect(screen.getAllByText(/Homework 20/)).toHaveLength(1);
  expect(screen.getAllByRole('article').map((article) => article.textContent)).toEqual(
    [...first, item('19')].map(({ text }) => expect.stringContaining(text))
  );
  expect(mocks.callFunction).toHaveBeenCalledTimes(4);
  expect(mocks.callFunction.mock.calls[2][1]).toMatchObject({
    take: 20,
    cursor: respond([first[20]]).cursor,
  });
  expect(mocks.callFunction.mock.calls[3][1]).toEqual(mocks.callFunction.mock.calls[2][1]);
});

it('ignores stale responses and immediately hides another Participant or Booking history', async () => {
  let resolve!: (value: ReturnType<typeof respond>) => void;
  mocks.callFunction.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      })
  );
  const mounted = render(view());
  expand();
  await waitFor(() => expect(mocks.callFunction).toHaveBeenCalledTimes(1));
  mounted.rerender(view('b'));
  expect(screen.getByRole('button', { name: 'Homework' })).toHaveAttribute(
    'aria-expanded',
    'false'
  );
  await act(async () => resolve(respond([item('01', ['a'])])));
  expect(screen.queryByText(/Homework 01/)).toBeNull();
  expect(mocks.callFunction).toHaveBeenCalledTimes(1);
  mocks.callFunction.mockResolvedValue(respond([item('02', ['b'])]));
  expand();
  await screen.findByText(/Homework 02/);
  mounted.rerender(view('b', 'another'));
  expect(screen.queryByText(/Homework 02/)).toBeNull();
});

it('distinguishes denial, empty and unavailable, clears revoked data and never retries a denied source', async () => {
  mockFirstHistoryPage();
  mocks.callFunction.mockRejectedValueOnce({ code: 'functions/permission-denied' });
  const mounted = render(view());
  expand();
  await screen.findByText(/Homework 40/);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(translations.en.lessonHomeworkDenied);
  expect(screen.queryByText(/Homework 40/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  expect(screen.queryByText(translations.en.lessonHomeworkEmpty)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  mounted.rerender(view('a', 'other', []));
  expand();
  expect(await screen.findByRole('status')).toHaveTextContent(
    translations.en.lessonContextUnavailable
  );
  expect(mocks.callFunction).toHaveBeenCalledTimes(3);
});

it('clears history on sign-out and makes no further reads', async () => {
  mocks.callFunction.mockResolvedValueOnce(respond([item('01')]));
  render(view());
  expand();
  await screen.findByText(/Homework 01/);
  act(() => useAuthStore.setState({ firebaseUser: null, authGeneration: 2 }));
  expect(screen.queryByText(/Homework 01/)).toBeNull();
  expand();
  await screen.findByRole('alert');
  expect(mocks.callFunction).toHaveBeenCalledOnce();
});

it('uses the callable to show authorized archival homework with neutral attribution', async () => {
  mocks.callFunction.mockResolvedValueOnce(
    respond([{ ...item('01'), archived: true, senderId: '', senderRole: 'client' }])
  );
  render(view());
  expand();
  await screen.findByText(/Homework 01/);
  expect(screen.getByRole('article')).toHaveTextContent(translations.en.chatArchivedHomeworkBadge);
  expect(screen.getByRole('article')).not.toHaveTextContent(translations.en.lessonHomeworkSender);
  expect(mocks.getDocs).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mocks.callFunction).toHaveBeenCalledWith(
    'queryChatMessages',
    { threadId: 'lesson', take: 1, homeworkOnly: true, includeArchivedHomework: true },
    { idempotencyKey: expect.any(String), maxAttempts: 1 }
  );
});

it('preserves history on a transient callable failure and allows a manual retry', async () => {
  mockFirstHistoryPage();
  mocks.callFunction
    .mockRejectedValueOnce({ code: 'functions/unavailable' })
    .mockResolvedValueOnce({ messages: [item('19')], cursor: null, hasMore: false });
  render(view());
  expand();
  await screen.findByText(/Homework 40/);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByText(/Homework 40/)).toBeTruthy();
  expect(mocks.callFunction).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText(/Homework 19/);
  expect(mocks.callFunction).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('clears loaded history when the callable reports expired authentication', async () => {
  mockFirstHistoryPage();
  mocks.callFunction.mockRejectedValueOnce({ code: 'functions/unauthenticated' });
  render(view());
  expand();
  await screen.findByText(/Homework 40/);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  await screen.findByRole('alert');
  expect(screen.queryByText(/Homework 40/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  expect(mocks.callFunction).toHaveBeenCalledTimes(3);
});

it('denies history without retry when a request for several chats reports expired authentication', async () => {
  mocks.callFunction.mockRejectedValueOnce({ code: 'functions/unauthenticated' });
  render(view('a', 'lesson', [source('a'), source('b')]));
  expand();
  await screen.findByRole('alert');
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  expect(mocks.callFunction).toHaveBeenCalledTimes(1);
});

it('closes pending history and safely reloads it on reopening', async () => {
  let finish!: (value: ReturnType<typeof respond>) => void;
  mocks.callFunction.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  render(view());
  expand();
  await waitFor(() => expect(mocks.callFunction).toHaveBeenCalledTimes(1));
  expand();
  await act(async () => finish(respond([item('01')])));
  expect(screen.queryByText(/Homework 01/)).toBeNull();
  mocks.callFunction.mockResolvedValueOnce(respond([item('02')]));
  expand();
  await screen.findByText(/Homework 02/);
  expect(screen.queryByText(/Homework 01/)).toBeNull();
});

it('discovers all 50 sources and excludes unrelated family Participants', async () => {
  const sources = Array.from({ length: 50 }, (_, i) =>
    source(`chat-${String(i).padStart(2, '0')}`)
  );
  sources.push({ threadId: 'foreign', label: 'Foreign', participantIds: ['other-child'] });
  mocks.callFunction.mockImplementation(async (_, { threads }: BatchInput) => ({
    threads: threads.map(({ threadId }) => ({
      threadId,
      ...respond([item(threadId.slice(-2))]),
    })),
  }));
  render(view('a', 'lesson', sources));
  expand();
  await screen.findByText(/Homework 49/);
  expect(screen.getAllByRole('article')).toHaveLength(20);
  expect(screen.queryByRole('combobox')).toBeNull();
  const batches = mocks.callFunction.mock.calls.map(([, { threads }]) =>
    (threads as BatchInput['threads']).map(({ threadId }) => threadId)
  );
  expect(batches.map(({ length }) => length)).toEqual([20, 20, 10]);
  expect(batches.flat()).toEqual(sources.slice(0, 50).map(({ threadId }) => threadId));
  expect(mocks.callFunction).toHaveBeenNthCalledWith(
    1,
    'queryChatMessages',
    {
      threads: batches[0].map((threadId) => ({ threadId, take: 1 })),
      homeworkOnly: true,
      includeArchivedHomework: true,
    },
    { idempotencyKey: expect.any(String), maxAttempts: 1 }
  );
});

it('offers a retry when the answer misses a requested chat', async () => {
  mocks.callFunction.mockResolvedValueOnce({ threads: [{ threadId: 'a', ...respond([item('01')]) }] });
  render(view('a', 'lesson', [source('a'), source('b')]));
  expand();
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
  expect(screen.queryByText(translations.en.lessonHomeworkEmpty)).toBeNull();
});

it.each(['en', 'ru'])('renders localized empty state in %s', async (language) => {
  localStorage.setItem('alpine_glide_lang', language);
  render(view());
  expect(screen.getByText(translations[language].lessonHomeworkScope)).toBeVisible();
  expect(mocks.callFunction).not.toHaveBeenCalled();
  expand();
  await screen.findByText(translations[language].lessonHomeworkEmpty);
  expect(screen.queryByText(translations[language].lessonHomeworkEmptyPage)).toBeNull();
});

it.each(['en', 'ru'])('allows manual pagination through hidden pages in %s', async (language) => {
  localStorage.setItem('alpine_glide_lang', language);
  const copy = translations[language];
  const hidden = Array.from({ length: 40 }, (_, i) => item(String(45 - i), ['b']));
  mocks.callFunction
    .mockResolvedValueOnce(respond(hidden.slice(0, 1), true))
    .mockResolvedValueOnce(respond(hidden.slice(1, 21), true))
    .mockResolvedValueOnce(respond([...hidden.slice(21), item('05', ['a'])], true))
    .mockResolvedValueOnce(respond([item('04')]));
  render(view());
  expand();

  for (const reads of [2, 3]) {
    await screen.findByText(copy.lessonHomeworkEmptyPage);
    expect(screen.queryByText(copy.lessonHomeworkEmpty)).toBeNull();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(mocks.callFunction).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getByRole('button', { name: copy.historyShowMore }));
  }

  await screen.findByText(/Homework 04/);
  expect(screen.getAllByRole('article').map((article) => article.textContent)).toEqual([
    expect.stringContaining('Homework 05'),
    expect.stringContaining('Homework 04'),
  ]);
  expect(screen.queryByRole('button', { name: copy.historyShowMore })).toBeNull();
  expect(mocks.callFunction).toHaveBeenCalledTimes(4);
});
