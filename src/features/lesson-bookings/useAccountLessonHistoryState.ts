import { useEffect, useState } from 'react';
import { useProfileStore } from '../profile/profileStore';
import { useAccountParticipantLessonStatsStore } from './accountParticipantLessonStatsStore';
import { useManagedParticipantsStore } from './managedParticipantsStore';
import { syncAccountParticipantLessonStatsFromServer } from './syncAccountParticipantLessonStats';
import { reloadManagedParticipants } from './useManagedParticipants';

/** The history is not even requested until the account is ready: do not wait for that forever. */
export const ACCOUNT_READY_LIMIT_MS = 15_000;

export interface AccountLessonHistoryState {
  /** The full lesson history has not been received yet: an empty list proves nothing. */
  readonly pending: boolean;
  /** It could not be received, and there is no earlier copy to show. */
  readonly error: boolean;
  readonly retry: () => void;
}

/** Whether the account's lesson history is complete enough to say that something is missing. */
export function useAccountLessonHistoryState(accountId: string): AccountLessonHistoryState {
  const loaded = useAccountParticipantLessonStatsStore(
    (state) => state.accountId === accountId && state.loaded
  );
  const historyFailed = useAccountParticipantLessonStatsStore(
    (state) => state.accountId === accountId && state.error !== undefined
  );
  const accountReady = useProfileStore((state) => state.canonicalReadyAccountId === accountId);
  // The participant list of an account that is not ready prepares it first, and fails with it.
  const preparationFailed = useManagedParticipantsStore(
    (state) => state.accountId === accountId && state.error !== undefined
  );
  const [overdue, setOverdue] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (accountReady) return;
    const limit = setTimeout(() => setOverdue(true), ACCOUNT_READY_LIMIT_MS);
    return () => {
      clearTimeout(limit);
      setOverdue(false);
    };
  }, [accountId, accountReady, attempt]);

  const error = !loaded && (accountReady ? historyFailed : preparationFailed || overdue);
  return {
    pending: !loaded && !error,
    error,
    retry: () => {
      if (accountReady) {
        void syncAccountParticipantLessonStatsFromServer(accountId);
        return;
      }
      // The history follows by itself once the account is ready.
      setAttempt((value) => value + 1);
      void reloadManagedParticipants(accountId);
    },
  };
}
