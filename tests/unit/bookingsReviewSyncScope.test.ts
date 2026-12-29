import { createElement, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../src/features/auth/authStore';
import { useBookingsSync } from '../../src/features/bookings/sync/useBookingsSync';
import { useLessonBookingStore } from '../../src/features/lesson-bookings/lessonBookingStore';

const mocks = vi.hoisted(() => ({
  accountReviews: vi.fn(async () => ({ scope: 'account_reviews', reviews: [], bookingStates: [] })),
  summaries: vi.fn(async () => ({ scope: 'public_summaries', summaries: [] })),
}));
vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryBookingInstructorCatalogueReadModels: async () => ({
    items: [
      {
        instructorId: 'instructor_scope_01',
        name: 'Coach',
        specialty: 'ski',
        isAvailable: true,
        pricePerHourKZT: 25000,
      },
    ],
  }),
  queryAccountInstructorReviewReadModels: mocks.accountReviews,
  queryInstructorReviewReadModels: vi.fn(),
  queryPublicInstructorRatingSummaries: mocks.summaries,
}));

function mount(pathname: string) {
  return renderHook(() => useBookingsSync(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(MemoryRouter, { initialEntries: [pathname] }, children),
  });
}
const addLesson = () =>
  act(async () =>
    useLessonBookingStore.setState({
      items: new Map([['booking_scope_01', { bookingId: 'booking_scope_01' }]]) as never,
    })
  );

beforeEach(() => {
  useAuthStore.setState({ authLoading: false });
  useAuthStore.getState().setFirebaseUser({ uid: 'account_scope_01' } as User);
  useAuthStore.setState({ authLoading: false });
  useLessonBookingStore.setState({ items: new Map() });
  vi.clearAllMocks();
});

it('asks for the reviews of a new lesson in the cabinet', async () => {
  mount('/cabinet');
  await waitFor(() => expect(mocks.summaries).toHaveBeenCalled());
  await addLesson();
  await waitFor(() => expect(mocks.accountReviews).toHaveBeenLastCalledWith(['booking_scope_01']));
});

it('asks for no ratings again when a lesson arrives where its reviews are not shown', async () => {
  mount('/');
  await waitFor(() => expect(mocks.summaries).toHaveBeenCalled());
  const before = mocks.summaries.mock.calls.length;
  await addLesson();
  expect(mocks.summaries).toHaveBeenCalledTimes(before);
  expect(mocks.accountReviews).not.toHaveBeenCalled();
});
