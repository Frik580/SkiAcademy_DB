import type { User } from 'firebase/auth';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../src/features/auth/authStore';
import { useProfileStore } from '../../src/features/profile/profileStore';
import { resetUserScopedStores } from '../../src/store/resetDataStores';
import type { UserProfile } from '../../src/types';

const mocks = vi.hoisted(() => ({
  ensureCanonicalSelfParticipant: vi.fn(),
  queryLessonBookingReadModels: vi.fn(),
  queryManagedParticipantPickerReadModels: vi.fn(),
}));
vi.mock('../../src/lib/canonical/canonicalAccountProvisioningClient', () => ({
  ensureCanonicalSelfParticipant: mocks.ensureCanonicalSelfParticipant,
}));
vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryLessonBookingReadModels: mocks.queryLessonBookingReadModels,
  queryManagedParticipantPickerReadModels: mocks.queryManagedParticipantPickerReadModels,
}));

import { resetAccountParticipantLessonStatsSyncStateForTests } from '../../src/features/lesson-bookings/syncAccountParticipantLessonStats';
import {
  ACCOUNT_READY_LIMIT_MS,
  useAccountLessonHistoryState,
} from '../../src/features/lesson-bookings/useAccountLessonHistoryState';
import { useAccountParticipantLessonStatsSync } from '../../src/features/lesson-bookings/useAccountParticipantLessonStatsSync';
import { useManagedParticipants } from '../../src/features/lesson-bookings/useManagedParticipants';

const accountId = 'account_history_state';

/** The cabinet: the sync waits for the account, the shell shows the participant list. */
function renderCabinet() {
  return renderHook(() => {
    const ready = useProfileStore((state) => state.canonicalReadyAccountId === accountId);
    useAccountParticipantLessonStatsSync(true, ready ? accountId : undefined);
    const { error: participantsError } = useManagedParticipants(accountId);
    return { ...useAccountLessonHistoryState(accountId), participantsError };
  });
}
const setReady = (ready: boolean) =>
  act(async () => {
    useProfileStore.setState({ canonicalReadyAccountId: ready ? accountId : null });
  });
const pending = { pending: true, error: false };
const failed = { pending: false, error: true };
const received = { pending: false, error: false };

beforeEach(() => {
  vi.clearAllMocks();
  resetAccountParticipantLessonStatsSyncStateForTests();
  resetUserScopedStores();
  useAuthStore.setState({ firebaseUser: { uid: accountId } as User, authGeneration: 1 });
  useProfileStore.setState({ userProfile: { uid: accountId } as UserProfile });
  mocks.ensureCanonicalSelfParticipant.mockResolvedValue(undefined);
  mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [] });
  mocks.queryLessonBookingReadModels.mockImplementation(async ({ scope }) => ({
    scope,
    items: [],
    hasMore: false,
  }));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('account lesson history state', () => {
  it.each(['resolves', 'rejects'])(
    'loads again when the account scope was reset during a load that later %s',
    async (outcome) => {
      const settle: Array<() => void> = [];
      const answer = { scope: 'account_history', items: [], hasMore: false };
      mocks.queryLessonBookingReadModels.mockImplementation(
        () =>
          new Promise((resolve, reject) =>
            settle.push(() =>
              outcome === 'resolves' ? resolve(answer) : reject(new Error('offline'))
            )
          )
      );
      const { result } = renderCabinet();
      await setReady(true);
      expect(settle).toHaveLength(2);
      await setReady(false);
      mocks.queryLessonBookingReadModels.mockResolvedValue(answer);
      await setReady(true);

      expect(mocks.queryLessonBookingReadModels).toHaveBeenCalledTimes(4);
      await waitFor(() => expect(result.current).toMatchObject(received));
      // The disowned load must not touch what the new one brought.
      await act(async () => settle.forEach((run) => run()));
      expect(result.current).toMatchObject(received);
    }
  );

  it('joins a load that is still its own', async () => {
    mocks.queryLessonBookingReadModels.mockReturnValue(new Promise(() => {}));
    const { result } = renderCabinet();
    await setReady(true);
    act(() => result.current.retry());
    expect(mocks.queryLessonBookingReadModels).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject(pending);
  });

  it('retries a history that failed', async () => {
    mocks.queryLessonBookingReadModels.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderCabinet();
    await setReady(true);
    await waitFor(() => expect(result.current).toMatchObject(failed));
    await act(async () => result.current.retry());
    await waitFor(() => expect(result.current).toMatchObject(received));
  });

  it('reports an account that could not be prepared and prepares it again on retry', async () => {
    mocks.ensureCanonicalSelfParticipant.mockRejectedValueOnce(new Error('unavailable'));
    const { result } = renderCabinet();
    expect(result.current).toMatchObject(pending);
    await waitFor(() => expect(result.current).toMatchObject(failed));
    expect(mocks.queryLessonBookingReadModels).not.toHaveBeenCalled();

    await act(async () => result.current.retry());
    expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(result.current.participantsError).toBeUndefined());
    expect(result.current).toMatchObject(pending);

    await setReady(true);
    await waitFor(() => expect(result.current).toMatchObject(received));
  });

  it('stops waiting for an account that never becomes ready, and recovers when it does', async () => {
    vi.useFakeTimers();
    const { result } = renderCabinet();
    await act(() => vi.advanceTimersByTimeAsync(ACCOUNT_READY_LIMIT_MS - 1));
    expect(result.current).toMatchObject(pending);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toMatchObject(failed);

    await act(async () => result.current.retry());
    expect(result.current).toMatchObject(pending);
    await act(() => vi.advanceTimersByTimeAsync(ACCOUNT_READY_LIMIT_MS));
    expect(result.current).toMatchObject(failed);

    await setReady(true);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current).toMatchObject(received);
  });

  it('ignores a failed participant list once the account is ready', async () => {
    mocks.queryManagedParticipantPickerReadModels.mockRejectedValue(new Error('offline'));
    const { result } = renderCabinet();
    await setReady(true);
    await waitFor(() => expect(result.current.participantsError).toBeDefined());
    expect(result.current).toMatchObject(received);
  });
});
