import { useEffect, useRef, useState } from 'react';
import { isInstructorWorkspaceUser } from '../../lib/workspaceRoutes';
import { useAuthStore } from '../auth/authStore';
import { useProfileStore } from '../profile/profileStore';
import {
  observeInstructorLessonRevenue,
  type InstructorRevenueRead,
} from './instructorLessonRevenue';

export function useInstructorLessonRevenue(accountId: string, instructorId: string | undefined) {
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const authenticated = useAuthStore((state) => state.firebaseUser?.uid === accountId);
  const awaitingAccount = useProfileStore((state) => state.profileLoading);
  const accountReady = useProfileStore((state) =>
    revenueAccountReady(state, accountId, instructorId)
  );
  const key = JSON.stringify([authGeneration, accountId, instructorId, 'all-time']);
  const [read, setRead] = useState<{ key: string; state: InstructorRevenueRead }>();
  const refresh = useRef<{ key: string; run: () => void }>(undefined);

  useEffect(() => {
    if (!authenticated || !instructorId || !accountReady) {
      setRead(undefined);
      return;
    }
    const observer = observeInstructorLessonRevenue({
      key,
      instructorId,
      isCurrent: () => {
        const auth = useAuthStore.getState();
        const profile = useProfileStore.getState();
        return (
          auth.authGeneration === authGeneration &&
          auth.firebaseUser?.uid === accountId &&
          revenueAccountReady(profile, accountId, instructorId)
        );
      },
      onState: (state) => setRead({ key, state }),
    });
    refresh.current = { key, run: observer.refresh };
    void observer.refresh();
    window.addEventListener('focus', observer.refresh);
    return () => {
      refresh.current = undefined;
      window.removeEventListener('focus', observer.refresh);
      observer.stop();
    };
  }, [key, authenticated, authGeneration, accountId, instructorId, accountReady]);

  const revenue: InstructorRevenueRead =
    !authenticated || !instructorId || (!accountReady && !awaitingAccount)
      ? { status: 'denied' }
      : accountReady && read?.key === key
        ? read.state
        : { status: 'loading' };
  return {
    revenue,
    retryRevenue: () => {
      if (refresh.current?.key === key) refresh.current.run();
    },
  };
}

function revenueAccountReady(
  {
    canonicalReadyAccountId,
    userProfile,
    profileLoading,
    profileLoadError,
  }: ReturnType<typeof useProfileStore.getState>,
  accountId: string,
  instructorId: string | undefined
): boolean {
  return (
    !profileLoading &&
    !profileLoadError &&
    canonicalReadyAccountId === accountId &&
    userProfile?.uid === accountId &&
    userProfile.instructorId === instructorId &&
    isInstructorWorkspaceUser(userProfile) &&
    userProfile.dataScope === 'live'
  );
}
