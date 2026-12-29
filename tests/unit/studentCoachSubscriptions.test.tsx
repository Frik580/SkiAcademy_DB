import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Booking, ChatMessage, Instructor, UserProfile } from '../../src/types';
import { translations } from '../../src/lib/i18n/translations';
import { useInstructorBookingMessages } from '../../src/features/student-cabinet/components/student/useInstructorBookingMessages';
import { subscribeToChatMessages } from '../../src/features/chat';
import {
  StudentCoachPanel,
  type CoachNavigation,
} from '../../src/features/student-cabinet/components/student/StudentCoachPanel';

const firebase = vi.hoisted(() => ({
  auth: { currentUser: null as { uid: string; getIdToken(): Promise<string> } | null },
}));
const fixture = {
  language: 'en' as 'en' | 'ru',
  listeners: [] as {
    id: string;
    signal: AbortSignal;
    receive: (messages: ChatMessage[]) => void;
    fail: () => void;
    disconnect: () => void;
  }[],
  homework: vi.fn(),
};
vi.mock('../../src/infrastructure/firebase', () => ({
  auth: firebase.auth,
  app: { options: { projectId: 'demo-ski-school-e2e' } },
  firebaseEmulatorConfig: { useEmulators: true, host: '127.0.0.1', ports: { functions: 5001 } },
  collection: vi.fn(),
  doc: vi.fn(),
  db: {},
}));
vi.mock('../../src/lib/functions/functionsClient', () => ({ callFunction: vi.fn() }));
vi.mock('../../src/app/providers/LanguageContext', () => ({
  useLanguage: () => ({
    language: fixture.language,
    t: (key: keyof typeof translations.en) => translations[fixture.language][key],
  }),
  translateInstructor: (instructor: Instructor) => instructor,
}));
vi.mock(
  '../../src/features/student-cabinet/components/student/useInstructorHomeworkHistory',
  () => ({
    useInstructorHomeworkHistory: (...args: unknown[]) => {
      fixture.homework(...args);
      return { messages: [], loading: false, error: false, hasMore: false };
    },
  })
);
vi.mock('../../src/features/student-cabinet/useSelectedParticipantLessonStats', () => ({
  useSelectedParticipantLessonStats: () => ({ evidence: [] }),
  instructorLessonCountFromEvidence: () => 0,
  latestAttendedLessonForInstructor: () => null,
}));
vi.mock('../../src/features/student-cabinet/usePresentedParticipantLessonFeedback', () => ({
  usePresentedParticipantLessonFeedback: () => ({
    participantId: 'child',
    instructorFeedback: () => [],
  }),
}));
vi.mock('../../src/features/profile', () => ({ InstructorCard: () => null }));
vi.mock('../../src/features/booking-collaboration', () => ({
  CoachParticipantAccessPanel: () => null,
}));
vi.mock('../../src/features/bookings/components/booking_chat/ChatMedia', () => ({
  ChatMedia: ({ value, name }: { value: string; name: string }) => <a href={value}>{name}</a>,
}));

const bookings = Array.from({ length: 3 }, (_, i) => ({
  id: `lesson-${i}`,
  userId: 'account',
  instructorId: 'coach',
  status: 'completed',
  date: '2026-01-01',
  time: '10:00',
})) as Booking[];
const onChat = vi.fn();
function panel(
  view: CoachNavigation['view'],
  participant = 'child',
  instructor = 'coach',
  rows = bookings
) {
  return (
    <StudentCoachPanel
      navigation={{ view, selectedInstructorId: view === 'list' ? null : instructor }}
      bookings={rows}
      courses={[]}
      instructors={
        [
          { id: 'coach', name: 'Coach' },
          { id: 'other', name: 'Other' },
        ] as Instructor[]
      }
      userProfile={{ uid: 'account', skillComments: { balance: 'Current comment' } } as UserProfile}
      selectedParticipantId={participant}
      onGoToTab={vi.fn()}
      onChat={onChat}
      onOpenLesson={vi.fn()}
      onBookInstructor={vi.fn()}
    />
  );
}
const active = () => fixture.listeners.filter((listener) => !listener.signal.aborted);
const video = (id = 'video', bookingId = 'lesson-0'): ChatMessage => ({
  id,
  bookingId,
  senderId: 'coach-account',
  senderName: 'Coach',
  senderAvatar: '',
  senderRole: 'instructor',
  senderInstructorId: 'coach',
  timestamp: '2026-01-01T12:00:00.000Z',
  text: id,
  attachmentType: 'video',
  attachmentUrl: 'https://example.com/video',
  attachmentName: 'Review',
});

function mockAccount(uid: string) {
  firebase.auth.currentUser = { uid, getIdToken: async () => `test-token-${uid}` };
}

const encoder = new TextEncoder();
const connect = vi.fn(async (input: string, init: RequestInit) => {
  const url = new URL(input);
  expect(url.pathname).toMatch(/\/demo-ski-school-e2e\/[^/]+\/chatMessagesStream$/);
  expect(new Headers(init.headers).get('Authorization')).toBe(
    `Bearer test-token-${firebase.auth.currentUser?.uid}`
  );
  const shared = url.searchParams.get('threadIds')?.split(',');
  if (shared) expect(url.searchParams.get('content')).toBe('messages');
  else expect(url.searchParams.get('includeArchivedHomework')).toBe('true');
  const ids = shared ?? [url.searchParams.get('threadId')!];
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (event: string) => controller.enqueue(encoder.encode(`${event}\n\n`));
        // One entry per chat: chats of one request share its connection and signal.
        for (const id of ids) {
          fixture.listeners.push({
            id,
            signal: init.signal!,
            receive: (messages) =>
              send(`data: ${JSON.stringify(shared ? { threadId: id, messages } : messages)}`),
            fail: () =>
              send(
                shared
                  ? `data: ${JSON.stringify({ threadId: id, denied: true })}`
                  : 'event: denied\ndata: {}'
              ),
            disconnect: () => {
              if (closed) return;
              closed = true;
              controller.close();
            },
          });
        }
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } }
  );
});

const renderPanel = async (...args: Parameters<typeof panel>) => {
  const view = render(panel(...args));
  await act(async () => {});
  return view;
};

beforeEach(() => {
  fixture.listeners = [];
  fixture.language = 'en';
  vi.clearAllMocks();
  mockAccount('account');
  vi.stubGlobal('fetch', connect);
});
afterEach(async () => {
  cleanup();
  await act(async () => fixture.listeners.forEach((listener) => listener.disconnect()));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('coach subscription measurements (three lesson threads)', () => {
  it.each([
    ['list', 0],
    ['chat', 0],
    ['videos', 3],
    ['comments', 0],
    ['homework', 0],
    ['recommendations', 0],
  ] as const)('%s: active ordinary-message listeners = %i', async (view, count) => {
    const { unmount } = await renderPanel(view);
    expect(active()).toHaveLength(count);
    expect(fixture.listeners).toHaveLength(count);
    expect(connect).toHaveBeenCalledTimes(count ? 1 : 0);
    expect(fixture.homework.mock.lastCall?.[2]).toBe(view === 'homework');
    unmount();
    expect(active()).toHaveLength(0);
  });

  it('opens the selected full chat using the original booking', () => {
    render(panel('chat'));
    fireEvent.click(screen.getByRole('button', { name: translations.en.scCoachOpenChat }));
    expect(onChat).toHaveBeenCalledWith(bookings[0]);
  });

  it.each(['ru', 'en'] as const)(
    'renders live video text and attachments (%s)',
    async (language) => {
      fixture.language = language;
      await renderPanel('videos');
      await act(async () =>
        active().forEach((listener, index) =>
          listener.receive([
            video(index === 0 ? 'video' : `video from ${listener.id}`, listener.id),
          ])
        )
      );
      expect(screen.getByText('video')).toBeTruthy();
      expect(screen.getByText('video from lesson-1')).toBeTruthy();
      expect(screen.getByText('video from lesson-2')).toBeTruthy();
      const attachments = screen.getAllByRole('link', { name: 'Review' });
      expect(attachments).toHaveLength(3);
      attachments.forEach((attachment) =>
        expect(attachment).toHaveAttribute('href', 'https://example.com/video')
      );
      await act(async () => active()[0].receive([video('new video')]));
      expect(screen.getByText('new video')).toBeTruthy();
      expect(screen.queryByText('video')).toBeNull();
    }
  );

  it('releases listeners across rapid navigation, returning, unmounting and reopening', async () => {
    const { rerender, unmount } = await renderPanel('videos');
    await act(async () =>
      active().forEach((listener) => listener.receive(listener.id === 'lesson-0' ? [video()] : []))
    );
    const old = active();
    for (const view of ['chat', 'comments', 'homework', 'recommendations', 'list'] as const) {
      await act(async () => rerender(panel(view)));
      expect(active()).toHaveLength(0);
    }
    expect(screen.queryByText('video')).toBeNull();
    await act(async () => rerender(panel('comments')));
    expect(screen.getByText(/Current comment/)).toBeTruthy();
    await act(async () => rerender(panel('videos')));
    expect(active()).toHaveLength(3);
    await act(async () => old.forEach((listener) => listener.receive([video('stale')])));
    expect(screen.queryByText('stale')).toBeNull();
    unmount();
    expect(active()).toHaveLength(0);
    await renderPanel('videos');
    expect(active()).toHaveLength(3);
    expect(screen.queryByText('video')).toBeNull();
  });

  it('cleans up instructor and Participant scopes, including a shared lesson', async () => {
    const otherRows = [{ ...bookings[0], id: 'other-lesson', instructorId: 'other' }] as Booking[];
    const { rerender } = await renderPanel('videos');
    const first = active();
    await act(async () =>
      first.forEach((listener) => listener.receive(listener.id === 'lesson-0' ? [video()] : []))
    );
    await act(async () => rerender(panel('videos', 'sibling')));
    expect(first.every((listener) => listener.signal.aborted)).toBe(true);
    expect(active()).toHaveLength(3);
    expect(screen.queryByText('video')).toBeNull();
    const second = active();
    await act(async () => rerender(panel('videos', 'sibling', 'other', otherRows)));
    expect(second.every((listener) => listener.signal.aborted)).toBe(true);
    expect(active().map((listener) => listener.id)).toEqual(['other-lesson']);
    await act(async () =>
      [...first, ...second].forEach((listener) => listener.receive([video('stale')]))
    );
    expect(screen.queryByText('stale')).toBeNull();
  });

  it.each(['ru', 'en'] as const)(
    'settles transport failures and offers a working retry (%s)',
    async (language) => {
      fixture.language = language;
      vi.useFakeTimers();
      for (let i = 0; i < 4; i++) {
        connect.mockResolvedValueOnce(new Response(null, { status: 503 }));
      }
      await renderPanel('videos');
      await act(async () => vi.advanceTimersByTimeAsync(3500));
      const failed = connect.mock.calls.map(([, init]) => init.signal);
      expect(failed).toHaveLength(4);
      expect(screen.getByRole('alert')).toHaveTextContent(translations[language].requestFailed);
      expect(screen.queryByText(translations[language].loading)).toBeNull();
      expect(screen.queryByText(translations[language].scCoachNoVideos)).toBeNull();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: translations[language].retry }));
      });
      expect(failed.every((signal) => signal?.aborted)).toBe(true);
      expect(active()).toHaveLength(3);
      await act(async () =>
        active().forEach((listener) =>
          listener.receive(listener.id === 'lesson-0' ? [video()] : [])
        )
      );
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('video')).toBeTruthy();
    }
  );

  it('does not fan out with 200 lessons outside videos; StrictMode leaves one listener per thread', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ ...bookings[0], id: `lesson-${i}` }));
    const { rerender, unmount } = render(
      <StrictMode>{panel('chat', 'child', 'coach', many)}</StrictMode>
    );
    expect(fixture.listeners).toHaveLength(0);
    await act(async () =>
      rerender(<StrictMode>{panel('videos', 'child', 'coach', many)}</StrictMode>)
    );
    expect(active()).toHaveLength(200);
    expect(connect).toHaveBeenCalledTimes(4);
    await act(async () =>
      rerender(<StrictMode>{panel('videos', 'child', 'coach', [...many].reverse())}</StrictMode>)
    );
    expect(fixture.listeners).toHaveLength(200);
    unmount();
    expect(active()).toHaveLength(0);
    await act(async () => {
      render(<StrictMode>{panel('videos')}</StrictMode>);
    });
    expect(fixture.listeners).toHaveLength(206);
    expect(active()).toHaveLength(3);
  });
});

describe('message hook lifecycle', () => {
  it('keeps the replacement stream shared when an earlier session with the same UID unsubscribes', async () => {
    const previous = vi.fn();
    const stopPrevious = subscribeToChatMessages('lesson-0', previous);
    await act(async () => {});
    const first = active()[0];
    mockAccount('account');
    const current = vi.fn();
    const stopCurrent = subscribeToChatMessages('lesson-0', current);
    stopPrevious();
    const sibling = vi.fn();
    const stopSibling = subscribeToChatMessages('lesson-0', sibling);
    try {
      await act(async () => {});
      expect(first.signal.aborted).toBe(true);
      expect(previous.mock.calls).toEqual([[[]]]);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(active()).toHaveLength(1);
      await act(async () => active()[0].receive([video('current session')]));
      expect(current).toHaveBeenCalledWith([video('current session')]);
      expect(sibling).toHaveBeenCalledWith([video('current session')]);
    } finally {
      stopSibling();
      stopCurrent();
    }
  });

  it('shares one Account and thread stream, reconnects, and clears revoked data', async () => {
    vi.useFakeTimers();
    const receive = vi.fn();
    const fail = vi.fn();
    const sibling = vi.fn();
    const stops = [
      subscribeToChatMessages('lesson-0', receive, fail),
      subscribeToChatMessages('lesson-0', sibling),
    ];
    try {
      await act(async () => {});
      expect(connect).toHaveBeenCalledTimes(1);
      const lesson = active()[0];
      await act(async () => lesson.receive([video()]));
      expect(receive).toHaveBeenLastCalledWith([video()]);
      expect(sibling).toHaveBeenLastCalledWith([video()]);

      await act(async () => lesson.disconnect());
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(connect).toHaveBeenCalledTimes(2);
      const reconnected = fixture.listeners.at(-1)!;
      expect(reconnected.id).toBe('lesson-0');
      await act(async () => reconnected.receive([video('reconnected')]));
      expect(receive).toHaveBeenLastCalledWith([video('reconnected')]);

      await act(async () => reconnected.fail());
      expect(receive).toHaveBeenLastCalledWith([]);
      expect(fail).toHaveBeenCalledTimes(1);
      await act(async () => reconnected.receive([video('after revocation')]));
      expect(receive).toHaveBeenCalledTimes(3);
    } finally {
      stops.forEach((stop) => stop());
    }
    expect(active()).toHaveLength(0);
  });

  it('clears one revoked chat of a shared stream and reconnects without it', async () => {
    vi.useFakeTimers();
    const view = await renderPanel('videos');
    const threadIds = (call: number) =>
      new URL(connect.mock.calls[call][0]).searchParams.get('threadIds');
    try {
      expect(connect).toHaveBeenCalledTimes(1);
      expect(threadIds(0)).toBe('lesson-0,lesson-1,lesson-2');
      const [first, second, third] = active();
      await act(async () => {
        first.receive([video('first')]);
        second.receive([video('second', 'lesson-1')]);
        third.receive([]);
      });
      await act(async () => first.fail());
      expect(screen.queryByText('first')).toBeNull();
      expect(screen.getByText('second')).toBeTruthy();
      expect(second.signal.aborted).toBe(false);

      await act(async () => second.disconnect());
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(connect).toHaveBeenCalledTimes(2);
      expect(threadIds(1)).toBe('lesson-1,lesson-2');
      await act(async () =>
        fixture.listeners.at(-2)!.receive([video('second again', 'lesson-1')])
      );
      expect(screen.getByText('second again')).toBeTruthy();
    } finally {
      view.unmount();
    }
    expect(active()).toHaveLength(0);
  });

  it('waits for the request window instead of failing when streams are limited', async () => {
    vi.useFakeTimers();
    connect.mockResolvedValueOnce(new Response(null, { status: 429 }));
    const { result, unmount } = renderHook(() => useInstructorBookingMessages(['a']));
    await act(async () => vi.advanceTimersByTimeAsync(59_000));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ loading: true, error: false });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(connect).toHaveBeenCalledTimes(2);
    await act(async () => active()[0].receive([video()]));
    expect(result.current).toMatchObject({ loading: false, error: false });
    unmount();
  });

  it('clears the previous Account immediately and ignores its late stream publications', async () => {
    const { result, rerender } = renderHook(
      ({ account }) => useInstructorBookingMessages(['lesson-0'], account),
      { initialProps: { account: 'account' } }
    );
    await act(async () => {});
    const previous = active()[0];
    await act(async () => previous.receive([video('previous account')]));
    expect(result.current.messages.map((message) => message.id)).toEqual(['previous account']);

    mockAccount('next-account');
    await act(async () => rerender({ account: 'next-account' }));
    expect(previous.signal.aborted).toBe(true);
    expect(result.current.messages).toEqual([]);
    expect(active()).toHaveLength(1);
    await act(async () => {
      previous.receive([video('late previous account')]);
      active()[0].receive([video('next account')]);
    });
    expect(result.current.messages.map((message) => message.id)).toEqual(['next account']);
  });

  it('deduplicates ids, stabilizes equivalent arrays, and clears removed threads immediately', async () => {
    const { result, rerender } = renderHook(({ ids }) => useInstructorBookingMessages(ids), {
      initialProps: { ids: ['b', 'a', 'a'] },
    });
    await act(async () => {});
    expect(active().map((listener) => listener.id)).toEqual(['a', 'b']);
    const incoming = [video('z'), { ...video('a'), timestamp: '2025-01-01' }];
    await act(async () => active().forEach((listener) => listener.receive(incoming)));
    expect(incoming.map((message) => message.id)).toEqual(['z', 'a']);
    expect(result.current.loading).toBe(false);
    await act(async () => rerender({ ids: ['a', 'b'] }));
    expect(fixture.listeners).toHaveLength(2);
    await act(async () => rerender({ ids: ['b'] }));
    expect(result.current.messages).toEqual([]);
    expect(result.current.loading).toBe(true);
    expect(active().map((listener) => listener.id)).toEqual(['b']);
    await act(async () => active()[0].receive([]));
    expect(result.current.loading).toBe(false);
    await act(async () => rerender({ ids: [] }));
    expect(result.current.messages).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(active()).toHaveLength(0);
  });

  it('ignores late success and error callbacks even when returning to the same scope', async () => {
    const { result, rerender, unmount } = renderHook(
      ({ scope }) => useInstructorBookingMessages(['a'], scope),
      {
        initialProps: { scope: 'account/child-a/coach' },
      }
    );
    await act(async () => {});
    const old = active()[0];
    await act(async () => old.receive([video('old')]));
    await act(async () => rerender({ scope: 'account/child-b/coach' }));
    expect(result.current.messages).toEqual([]);
    await act(async () => rerender({ scope: 'account/child-a/coach' }));
    await act(async () => {
      old.receive([video('stale')]);
      old.fail();
    });
    expect(result.current.messages).toEqual([]);
    expect(result.current.error).toBe(false);
    await act(async () => active()[0].receive([video('new')]));
    expect(result.current.messages.map((message) => message.id)).toEqual(['new']);
    const last = active()[0];
    unmount();
    await act(async () => {
      last.receive([video('unmounted')]);
      last.fail();
    });
    expect(active()).toHaveLength(0);
  });

  it('settles mixed success/errors without losing successful videos', async () => {
    const { result } = renderHook(() => useInstructorBookingMessages(['a', 'b']));
    await act(async () => {});
    await act(async () => active()[0].receive([video()]));
    expect(result.current.loading).toBe(true);
    await act(async () => active()[1].fail());
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(true);
    expect(result.current.messages).toHaveLength(1);
  });

  it('uses an unambiguous key for thread ids', async () => {
    const { rerender } = renderHook(({ ids }) => useInstructorBookingMessages(ids), {
      initialProps: { ids: ['a,b'] },
    });
    await act(async () => {});
    const [previous] = active();
    await act(async () => rerender({ ids: ['a', 'b'] }));
    expect(previous.signal.aborted).toBe(true);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(active().map((listener) => listener.id)).toEqual(['a', 'b']);
  });
});
