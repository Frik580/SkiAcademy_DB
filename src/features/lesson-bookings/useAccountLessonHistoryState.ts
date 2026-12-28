import { useAccountParticipantLessonStatsStore } from './accountParticipantLessonStatsStore';
import { syncAccountParticipantLessonStatsFromServer } from './syncAccountParticipantLessonStats';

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
  const failed = useAccountParticipantLessonStatsStore(
    (state) => state.accountId === accountId && !state.loaded && state.error !== undefined
  );
  return {
    pending: !loaded && !failed,
    error: failed,
    retry: () => void syncAccountParticipantLessonStatsFromServer(accountId),
  };
}
