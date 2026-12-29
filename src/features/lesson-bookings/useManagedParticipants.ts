import { useCallback, useEffect } from 'react';
import type { ManagedParticipantOption } from './lessonBookingContracts';
import { useAuthStore } from '../auth/authStore';
import { useProfileStore } from '../profile/profileStore';
import { readableAccountId } from '../profile/readableAccount';
import { useManagedParticipantsStore } from './managedParticipantsStore';

const EMPTY_PARTICIPANTS: readonly ManagedParticipantOption[] = [];
const inFlightRequests = new Map<string, Promise<void>>();
/** The header and the cabinet appear at about the same time and both take the preloaded list. */
const PRELOAD_FRESH_MS = 10_000;
/** The list loaded ahead of its first consumers, which take it instead of asking again. */
let preloaded: { readonly requestKey: string; answeredAt?: number } | undefined;

function hasFreshPreload(requestKey: string): boolean {
  if (preloaded?.requestKey !== requestKey) return false;
  if (preloaded.answeredAt === undefined) return true;
  return (
    useManagedParticipantsStore.getState().error === undefined &&
    Date.now() - preloaded.answeredAt < PRELOAD_FRESH_MS
  );
}

function isAccountReadable(accountId: string): boolean {
  return readableAccountId(useProfileStore.getState(), accountId) === accountId;
}

function isCurrentManagedParticipantRequest(generation: number, accountId: string): boolean {
  const auth = useAuthStore.getState();
  return (
    auth.authGeneration === generation &&
    auth.firebaseUser?.uid === accountId &&
    (useProfileStore.getState().userProfile?.uid === accountId || isAccountReadable(accountId))
  );
}

async function loadManagedParticipants(
  requestGeneration: number,
  requestAccountId: string
): Promise<void> {
  const requestKey = `${requestGeneration}:${requestAccountId}`;
  const pendingRequest = inFlightRequests.get(requestKey);
  if (pendingRequest) return pendingRequest;

  const scope = { accountId: requestAccountId, authGeneration: requestGeneration };
  useManagedParticipantsStore.getState().beginLoad(scope);
  const request = (async () => {
    try {
      if (!isCurrentManagedParticipantRequest(requestGeneration, requestAccountId)) return;
      // Signed-in accounts only: guests never download the command and read-model clients.
      const [{ ensureCanonicalSelfParticipant }, { queryManagedParticipantPickerReadModels }] =
        await Promise.all([
          import('../../lib/canonical/canonicalAccountProvisioningClient'),
          import('../../lib/canonical/canonicalReadModelClient'),
        ]);
      if (!isCurrentManagedParticipantRequest(requestGeneration, requestAccountId)) return;
      // The server refuses the list until the command has initialized a new Account.
      // A ready Account does not wait: the command does not change its listed Participants.
      const readable = isAccountReadable(requestAccountId);
      if (!readable) {
        await ensureCanonicalSelfParticipant(requestAccountId);
        if (!isCurrentManagedParticipantRequest(requestGeneration, requestAccountId)) return;
      }
      const result = await queryManagedParticipantPickerReadModels({}).catch(async (error) => {
        // The Account was only expected to be ready, and its snapshot said otherwise meanwhile.
        if (
          !readable ||
          isAccountReadable(requestAccountId) ||
          !isCurrentManagedParticipantRequest(requestGeneration, requestAccountId)
        )
          throw error;
        await ensureCanonicalSelfParticipant(requestAccountId);
        return queryManagedParticipantPickerReadModels({});
      });
      if (!isCurrentManagedParticipantRequest(requestGeneration, requestAccountId)) return;
      useManagedParticipantsStore.getState().replaceParticipants({
        ...scope,
        participants: result.items.map((item) => ({
          participantId: item.participantId,
          participantManagementId: item.participantManagementId,
          displayName: item.displayName,
          discipline: item.discipline,
          skillLevel: item.skillLevel,
          age: item.age,
          authority: item.authority,
          revision: item.revision,
          ...(item.instructorComment ? { instructorComment: item.instructorComment } : {}),
          ...(item.avatarUrl ? { avatarUrl: item.avatarUrl } : {}),
        })),
      });
    } catch (loadError) {
      if (!isCurrentManagedParticipantRequest(requestGeneration, requestAccountId)) return;
      useManagedParticipantsStore.getState().setError({
        ...scope,
        error: loadError instanceof Error ? loadError.message : 'Failed to load participants.',
      });
    }
  })();
  inFlightRequests.set(requestKey, request);
  try {
    await request;
  } finally {
    if (inFlightRequests.get(requestKey) === request) inFlightRequests.delete(requestKey);
  }
}

/** Loads the list again for a caller that does not show it; an unready account is prepared first. */
export async function reloadManagedParticipants(accountId: string): Promise<void> {
  const { authGeneration } = useAuthStore.getState();
  if (!isCurrentManagedParticipantRequest(authGeneration, accountId)) return;
  return loadManagedParticipants(authGeneration, accountId);
}

/** Starts the list of a readable Account before the cabinet that shows it is on the screen. */
export async function preloadManagedParticipants(accountId: string): Promise<void> {
  const { authGeneration } = useAuthStore.getState();
  const stored = useManagedParticipantsStore.getState();
  if (
    !isAccountReadable(accountId) ||
    !isCurrentManagedParticipantRequest(authGeneration, accountId) ||
    // A consumer was first.
    (stored.accountId === accountId && stored.authGeneration === authGeneration)
  )
    return;
  const preload = { requestKey: `${authGeneration}:${accountId}`, answeredAt: undefined };
  preloaded = preload;
  await loadManagedParticipants(authGeneration, accountId);
  if (preloaded === preload) preloaded = { ...preload, answeredAt: Date.now() };
}

/** Outside the cabinet the preloaded list grows old: its next consumer asks again. */
export function discardPreloadedManagedParticipants(): void {
  preloaded = undefined;
}

export function useManagedParticipants(accountId: string | undefined) {
  const firebaseUid = useAuthStore((state) => state.firebaseUser?.uid);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const profileUid = useProfileStore((state) => state.userProfile?.uid);
  const storedAccountId = useManagedParticipantsStore((state) => state.accountId);
  const storedAuthGeneration = useManagedParticipantsStore((state) => state.authGeneration);
  const storedParticipants = useManagedParticipantsStore((state) => state.participants);
  const storedLoading = useManagedParticipantsStore((state) => state.loading);
  const storedError = useManagedParticipantsStore((state) => state.error);
  const authenticatedAccountId = firebaseUid;
  const bootstrapReady =
    Boolean(accountId) &&
    accountId === authenticatedAccountId &&
    profileUid === authenticatedAccountId;

  const reload = useCallback(async () => {
    if (!accountId || !authenticatedAccountId || !bootstrapReady) {
      return;
    }
    return loadManagedParticipants(authGeneration, authenticatedAccountId);
  }, [accountId, authenticatedAccountId, authGeneration, bootstrapReady]);

  useEffect(() => {
    if (bootstrapReady && hasFreshPreload(`${authGeneration}:${accountId}`)) return;
    void reload();
  }, [accountId, authGeneration, bootstrapReady, reload]);

  const isCurrentScope =
    storedAccountId === authenticatedAccountId && storedAuthGeneration === authGeneration;
  return {
    participants: bootstrapReady && isCurrentScope ? storedParticipants : EMPTY_PARTICIPANTS,
    loading: bootstrapReady && (!isCurrentScope || storedLoading),
    error: bootstrapReady && isCurrentScope ? storedError : undefined,
    reload,
  };
}
