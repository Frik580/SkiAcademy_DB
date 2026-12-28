import type { User } from 'firebase/auth';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeAuthenticatedCanonicalCommand: vi.fn(),
  queryManagedParticipantPickerReadModels: vi.fn(),
}));

vi.mock('../../src/lib/canonical/canonicalCommandClient', () => ({
  executeAuthenticatedCanonicalCommand: mocks.executeAuthenticatedCanonicalCommand,
}));

vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryManagedParticipantPickerReadModels: mocks.queryManagedParticipantPickerReadModels,
}));

import { useAuthStore } from '../../src/features/auth/authStore';
import { useCanonicalAccountProvisioningSync } from '../../src/features/auth/sync/useCanonicalAccountProvisioningSync';
import { useManagedParticipants } from '../../src/features/lesson-bookings/useManagedParticipants';
import { useProfileStore } from '../../src/features/profile/profileStore';
import { ensureCanonicalSelfParticipant } from '../../src/lib/canonical/canonicalAccountProvisioningClient';
import { resetUserScopedStores } from '../../src/store/resetDataStores';
import type { UserProfile } from '../../src/types';

const success = { status: 'success', kind: 'provision_self_participant', correlationId: 'c' };
const refused = {
  status: 'error',
  kind: 'provision_self_participant',
  correlationId: 'c',
  error: { code: 'forbidden', correlationId: 'c' },
};

function item(participantId: string, authority: 'self' | 'guardian' = 'self') {
  return {
    participantId,
    participantManagementId: `management_${participantId}`,
    displayName: participantId,
    discipline: 'ski',
    skillLevel: 'beginner',
    age: { kind: 'age_years', years: 18 },
    authority,
    revision: 1,
  };
}

function signIn(uid: string, { ready }: { ready: boolean }) {
  useAuthStore.getState().setFirebaseUser({ uid } as User);
  useProfileStore.setState({
    userProfile: { uid, email: '', displayName: uid, role: 'user', avatarUrl: '' } as UserProfile,
    canonicalReadyAccountId: ready ? uid : null,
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

/** The store sync, the navigation bar and the cabinet ask for the same Account together. */
function renderScreen(accountId: string) {
  return renderHook(
    (props: { accountId: string }) => {
      useCanonicalAccountProvisioningSync();
      useManagedParticipants(props.accountId);
      return useManagedParticipants(props.accountId);
    },
    { initialProps: { accountId } }
  );
}

describe('self Participant provisioning on a screen load', () => {
  // The command is shared for the whole sign-in session, so every test uses its own Account.
  let accountId: string;
  let testNumber = 0;

  beforeEach(() => {
    vi.resetAllMocks();
    useAuthStore.setState({ firebaseUser: null, authLoading: false, authGeneration: 0 });
    resetUserScopedStores();
    accountId = `account_chain_${++testNumber}`;
    mocks.executeAuthenticatedCanonicalCommand.mockResolvedValue(success);
    mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [item('self')] });
  });

  it('shows the list of a ready Account while its only command is still running', async () => {
    const command = deferred<typeof success>();
    mocks.executeAuthenticatedCanonicalCommand.mockReturnValue(command.promise);
    signIn(accountId, { ready: true });
    const { result } = renderScreen(accountId);

    await waitFor(() => expect(result.current.participants).toHaveLength(1));
    expect(result.current.loading).toBe(false);
    await act(async () => command.resolve(success));
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledOnce();
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledOnce();
  });

  it('keeps a new Account waiting for the single command, and does not reload when ready', async () => {
    const command = deferred<typeof success>();
    mocks.executeAuthenticatedCanonicalCommand.mockReturnValue(command.promise);
    signIn(accountId, { ready: false });
    const { result } = renderScreen(accountId);

    await waitFor(() => expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledOnce());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.queryManagedParticipantPickerReadModels).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(true);

    await act(async () => command.resolve(success));
    await waitFor(() => expect(result.current.participants).toHaveLength(1));
    act(() => useProfileStore.getState().setCanonicalReadyAccountId(accountId));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledOnce();
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledOnce();
  });

  it('shows the list of a ready Account when the command fails', async () => {
    mocks.executeAuthenticatedCanonicalCommand.mockResolvedValue(refused);
    signIn(accountId, { ready: true });
    const { result } = renderScreen(accountId);

    await waitFor(() => expect(result.current.participants).toHaveLength(1));
    expect(result.current.error).toBeUndefined();
  });

  it('reports a failed command of a new Account and sends it again on reload', async () => {
    mocks.executeAuthenticatedCanonicalCommand.mockRejectedValue(new Error('unavailable'));
    signIn(accountId, { ready: false });
    const { result } = renderScreen(accountId);

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(mocks.queryManagedParticipantPickerReadModels).not.toHaveBeenCalled();
    const failed = mocks.executeAuthenticatedCanonicalCommand.mock.calls.length;

    mocks.executeAuthenticatedCanonicalCommand.mockResolvedValue(success);
    await act(async () => result.current.reload());
    expect(result.current.participants).toHaveLength(1);
    expect(result.current.error).toBeUndefined();
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledTimes(failed + 1);
  });

  it('requests the list of a ready Account once, even if it has no self Participant', async () => {
    // Such an Account exists on Staging: the command only replays its earlier success.
    mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [] });
    signIn(accountId, { ready: true });
    const { result } = renderScreen(accountId);

    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.participants).toEqual([]);
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledOnce();
    expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledOnce();
  });

  it('sends one command per Account and never shows the previous list after a switch', async () => {
    const firstList = deferred<{ items: ReturnType<typeof item>[] }>();
    mocks.queryManagedParticipantPickerReadModels.mockReturnValueOnce(firstList.promise);
    signIn(accountId, { ready: true });
    const { result, rerender } = renderScreen(accountId);
    await waitFor(() =>
      expect(mocks.queryManagedParticipantPickerReadModels).toHaveBeenCalledOnce()
    );

    const nextAccountId = `${accountId}_next`;
    mocks.queryManagedParticipantPickerReadModels.mockResolvedValue({ items: [item('next')] });
    act(() => {
      resetUserScopedStores();
      signIn(nextAccountId, { ready: true });
    });
    rerender({ accountId: nextAccountId });
    await waitFor(() => expect(result.current.participants[0]?.displayName).toBe('next'));
    await act(async () => firstList.resolve({ items: [item('previous')] }));

    expect(result.current.participants.map((entry) => entry.displayName)).toEqual(['next']);
    expect(mocks.executeAuthenticatedCanonicalCommand.mock.calls.map(([id]) => id)).toEqual([
      accountId,
      nextAccountId,
    ]);
  });

  it('sends the command again after signing back in, even if the first one is still running', async () => {
    const firstSession = deferred<typeof success>();
    mocks.executeAuthenticatedCanonicalCommand.mockReturnValueOnce(firstSession.promise);
    signIn(accountId, { ready: false });
    const { result, rerender } = renderScreen(accountId);
    await waitFor(() => expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledOnce());

    act(() => useAuthStore.getState().setFirebaseUser(null));
    act(() => signIn(accountId, { ready: false }));
    rerender({ accountId });
    await waitFor(() => expect(result.current.participants).toHaveLength(1));
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledTimes(2);

    // The late result of the first session does not replace the second one.
    await act(async () => firstSession.resolve(refused as never));
    await ensureCanonicalSelfParticipant(accountId);
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledTimes(2);
  });

  it('shares one command between callers and repeats it only after a failure', async () => {
    mocks.executeAuthenticatedCanonicalCommand.mockResolvedValueOnce(refused);
    const [left, right] = await Promise.allSettled([
      ensureCanonicalSelfParticipant(accountId),
      ensureCanonicalSelfParticipant(accountId),
    ]);
    expect([left.status, right.status]).toEqual(['rejected', 'rejected']);
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledOnce();

    await ensureCanonicalSelfParticipant(accountId);
    await ensureCanonicalSelfParticipant(accountId);
    expect(mocks.executeAuthenticatedCanonicalCommand).toHaveBeenCalledTimes(2);
  });
});
