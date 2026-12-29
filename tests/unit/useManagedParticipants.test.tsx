import type { User } from 'firebase/auth';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../src/features/auth/authStore';
import { useProfileStore } from '../../src/features/profile/profileStore';
import { resetUserScopedStores } from '../../src/store/resetDataStores';
import type { UserProfile } from '../../src/types';

const mocks = vi.hoisted(() => ({
  ensureCanonicalSelfParticipant: vi.fn(),
  queryManagedParticipantPickerReadModels: vi.fn(),
}));

vi.mock('../../src/lib/canonical/canonicalAccountProvisioningClient', () => ({
  ensureCanonicalSelfParticipant: mocks.ensureCanonicalSelfParticipant,
}));

vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryManagedParticipantPickerReadModels: mocks.queryManagedParticipantPickerReadModels,
}));

import {
  discardPreloadedManagedParticipants,
  preloadManagedParticipants,
  useManagedParticipants,
} from '../../src/features/lesson-bookings/useManagedParticipants';
import { rememberReadyAccount } from '../../src/features/profile/readableAccount';

const selfItem = {
  participantId: 'participant_self',
  participantManagementId: 'management_self',
  displayName: 'Self Client',
  discipline: 'ski' as const,
  skillLevel: 'beginner',
  age: { kind: 'age_years' as const, years: 18 },
  authority: 'self' as const,
  revision: 1,
};

const otherItem = {
  ...selfItem,
  participantId: 'participant_b',
  participantManagementId: 'management_b',
  displayName: 'Account B',
};

function firebaseUser(uid: string): User {
  return { uid } as User;
}

function profileFor(uid: string): UserProfile {
  return {
    uid,
    email: `${uid}@example.com`,
    displayName: uid,
    role: 'user',
    avatarUrl: '',
  };
}

function seedAuthenticatedProfile(uid: string) {
  useAuthStore.getState().setFirebaseUser(firebaseUser(uid));
  useProfileStore.setState({
    userProfile: profileFor(uid),
    profileLoading: false,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('useManagedParticipants', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    discardPreloadedManagedParticipants();
    useAuthStore.setState({ firebaseUser: null, authLoading: false, authGeneration: 0 });
    resetUserScopedStores();
    mocks.ensureCanonicalSelfParticipant.mockResolvedValue(undefined);
    mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [selfItem] });
  });

  it('provisions through the canonical command before loading the picker', async () => {
    seedAuthenticatedProfile('account_self');
    const { result } = renderHook(() => useManagedParticipants('account_self'));

    await waitFor(() => expect(result.current.participants).toHaveLength(1));
    expect(result.current.loading).toBe(false);
    expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledWith('account_self');
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledWith({});
    expect(mocks.ensureCanonicalSelfParticipant.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.queryManagedParticipantPickerReadModels.mock.invocationCallOrder[0]!
    );
    expect(result.current.participants).toEqual([
      {
        participantId: 'participant_self',
        participantManagementId: 'management_self',
        displayName: 'Self Client',
        discipline: 'ski',
        skillLevel: 'beginner',
        age: { kind: 'age_years', years: 18 },
        authority: 'self',
        revision: 1,
      },
    ]);
  });

  it('H. does not issue a picker read while Firebase Auth is resolved but profile is pending', async () => {
    useAuthStore.getState().setFirebaseUser(firebaseUser('account_self'));
    const { result } = renderHook(() => useManagedParticipants('account_self'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(useProfileStore.getState().userProfile).toBeNull();
    expect(mocks.ensureCanonicalSelfParticipant).not.toHaveBeenCalled();
    expect(mocks.queryManagedParticipantPickerReadModels).not.toHaveBeenCalled();
    expect(result.current.participants).toEqual([]);
  });

  it('I. issues an authenticated picker read after profile success and provisioning', async () => {
    seedAuthenticatedProfile('account_self');
    const { result } = renderHook(() => useManagedParticipants('account_self'));

    await waitFor(() => expect(result.current.participants).toHaveLength(1));
    expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledWith('account_self');
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledWith({});
  });

  it('J. drops a stale picker request after profile parse failure', async () => {
    const picker = deferred<{ items: (typeof selfItem)[] }>();
    mocks.queryManagedParticipantPickerReadModels.mockReturnValue(picker.promise);
    seedAuthenticatedProfile('account_self');
    const { result } = renderHook(() => useManagedParticipants('account_self'));

    await waitFor(() => expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledOnce());
    act(() => {
      useProfileStore.getState().resetProfileState();
    });
    picker.resolve({ items: [selfItem] });

    await waitFor(() => expect(result.current.participants).toEqual([]));
    expect(result.current.loading).toBe(false);
  });

  it('K. never executes B picker under A or null auth after a direct A → B switch', async () => {
    const pickerA = deferred<{ items: (typeof selfItem)[] }>();
    mocks.queryManagedParticipantPickerReadModels.mockReturnValueOnce(pickerA.promise);
    mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [otherItem] });

    seedAuthenticatedProfile('account_a');
    const { result, rerender } = renderHook(
      ({ accountId }: { accountId: string | undefined }) => useManagedParticipants(accountId),
      { initialProps: { accountId: 'account_a' } }
    );

    await waitFor(() =>
      expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledWith('account_a')
    );

    act(() => {
      useAuthStore.getState().setFirebaseUser(null);
    });
    rerender({ accountId: undefined });
    await act(async () => {
      pickerA.resolve({ items: [selfItem] });
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.participants).toEqual([]));
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(1);

    seedAuthenticatedProfile('account_b');
    rerender({ accountId: 'account_b' });

    await waitFor(() => expect(result.current.participants[0]?.displayName).toBe('Account B'));
    expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenLastCalledWith('account_b');
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(2);
  });

  it('L. delayed A picker response cannot populate B participant state', async () => {
    const pickerA = deferred<{ items: (typeof selfItem)[] }>();
    mocks.queryManagedParticipantPickerReadModels.mockReturnValueOnce(pickerA.promise);
    mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [otherItem] });

    seedAuthenticatedProfile('account_a');
    const { result, rerender } = renderHook(
      ({ accountId }: { accountId: string | undefined }) => useManagedParticipants(accountId),
      { initialProps: { accountId: 'account_a' } }
    );

    await waitFor(() =>
      expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledWith('account_a')
    );

    act(() => {
      useAuthStore.getState().setFirebaseUser(firebaseUser('account_b'));
    });
    rerender({ accountId: undefined });
    act(() => {
      useProfileStore.setState({
        userProfile: profileFor('account_b'),
        profileLoading: false,
      });
    });
    rerender({ accountId: 'account_b' });

    await waitFor(() => expect(result.current.participants[0]?.displayName).toBe('Account B'));
    await act(async () => {
      pickerA.resolve({ items: [selfItem] });
      await Promise.resolve();
    });

    expect(result.current.participants).toEqual([
      {
        participantId: 'participant_b',
        participantManagementId: 'management_b',
        displayName: 'Account B',
        discipline: 'ski',
        skillLevel: 'beginner',
        age: { kind: 'age_years', years: 18 },
        authority: 'self',
        revision: 1,
      },
    ]);
  });

  describe('list asked for before the profile snapshot', () => {
    const accountId = 'account_self';
    const answerSnapshot = (ready: boolean) =>
      useProfileStore.setState({
        userProfile: profileFor(accountId),
        profileLoading: false,
        canonicalReadyAccountId: ready ? accountId : null,
      });

    beforeEach(() => {
      useAuthStore.getState().setFirebaseUser(firebaseUser(accountId));
      rememberReadyAccount(accountId);
    });

    it('is taken by consumers that appear with it, without a request or the command', async () => {
      await act(() => preloadManagedParticipants(accountId));
      act(() => answerSnapshot(true));
      // The header and the cabinet are two consumers in the same commit.
      const loading: boolean[] = [];
      const { unmount } = renderHook(() => {
        const lists = [useManagedParticipants(accountId), useManagedParticipants(accountId)];
        loading.push(...lists.map((list) => list.loading));
        return lists;
      });
      await act(async () => undefined);
      expect(loading).not.toContain(true);
      expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(1);
      expect(mocks.ensureCanonicalSelfParticipant).not.toHaveBeenCalled();

      unmount();
      const later = Date.now() + 11_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      renderHook(() => useManagedParticipants(accountId));
      vi.mocked(Date.now).mockRestore();
      await waitFor(() =>
        expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(2)
      );
    });

    it('is asked for again after the cabinet has been left', async () => {
      await act(() => preloadManagedParticipants(accountId));
      act(() => answerSnapshot(true));
      discardPreloadedManagedParticipants();
      renderHook(() => useManagedParticipants(accountId));
      await waitFor(() =>
        expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(2)
      );
    });

    it('is asked for again by the consumer when the early request failed', async () => {
      mocks.queryManagedParticipantPickerReadModels.mockRejectedValueOnce(new Error('offline'));
      await act(() => preloadManagedParticipants(accountId));
      act(() => answerSnapshot(true));
      const { result } = renderHook(() => useManagedParticipants(accountId));
      await waitFor(() => expect(result.current.participants).toHaveLength(1));
      expect(result.current.error).toBeUndefined();
    });

    it('initializes the Account when the hint was wrong and the server refused', async () => {
      let refuse!: () => void;
      mocks.queryManagedParticipantPickerReadModels.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(new Error('permission-denied'));
          })
      );
      const loading = preloadManagedParticipants(accountId);
      await waitFor(() =>
        expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(1)
      );
      act(() => answerSnapshot(false));
      const { result } = renderHook(() => useManagedParticipants(accountId));
      await act(async () => {
        refuse();
        await loading;
      });
      await waitFor(() => expect(result.current.participants).toHaveLength(1));
      expect(mocks.ensureCanonicalSelfParticipant).toHaveBeenCalledWith(accountId);
      expect(result.current.error).toBeUndefined();
    });

    it('never reaches the next Account', async () => {
      const answer = deferred<{ items: (typeof selfItem)[] }>();
      mocks.queryManagedParticipantPickerReadModels.mockReturnValueOnce(answer.promise);
      const loading = preloadManagedParticipants(accountId);
      await waitFor(() =>
        expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledTimes(1)
      );
      act(() => useAuthStore.getState().setFirebaseUser(firebaseUser('account_other')));
      await preloadManagedParticipants('account_other');
      await act(async () => {
        answer.resolve({ items: [selfItem] });
        await loading;
      });
      act(() =>
        useProfileStore.setState({
          userProfile: profileFor('account_other'),
          profileLoading: false,
          canonicalReadyAccountId: 'account_other',
        })
      );
      mocks.queryManagedParticipantPickerReadModels.mockResolvedValueOnce({ items: [otherItem] });
      const { result } = renderHook(() => useManagedParticipants('account_other'));
      expect(result.current.participants).toHaveLength(0);
      await waitFor(() =>
        expect(result.current.participants.map((item) => item.displayName)).toEqual(['Account B'])
      );
    });
  });
});
