import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuthStore } from '../features/auth/authStore';
import { hadSession } from '../features/auth/sessionHint';
import { useSessionSync } from '../features/auth/sync/useSessionSync';
import { useBookingsStore } from '../features/bookings/bookingsStore';
import { useCourseEnrollmentStore } from '../features/course-enrollments/courseEnrollmentStore';
import { useCoursesStore } from '../features/courses/coursesStore';
import { useCatalogueCourses } from '../features/courses/sync/useCatalogueCourses';
import { useProfileStore } from '../features/profile/profileStore';
import { isPublicHomeEnabled, usePublicHomeStore } from '../features/public-home/publicHomeStore';
import { usePublicHomeSync } from '../features/public-home/usePublicHomeSync';
import { loadUiTranslations, readInitialUiLanguage } from '../lib/i18n/uiTranslations';
import { whenPageIsQuiet } from '../lib/whenPageIsQuiet';
import { logger } from '../shared';
import { useDataSyncScope } from './useDataSyncScope';

type StoreSyncModule = typeof import('./StoreSync');
let loadedModule: StoreSyncModule | undefined;
let request: Promise<StoreSyncModule> | undefined;

/** One shared request; a failed one can be repeated. */
export function loadStoreSync(): Promise<StoreSyncModule> {
  // The subscriptions report problems in words, so the texts come with them.
  request ??= Promise.all([
    import('./StoreSync'),
    loadUiTranslations(readInitialUiLanguage(), 'all'),
  ]).then(
    ([module]) => (loadedModule = module),
    (error: unknown) => {
      request = undefined;
      throw error;
    }
  );
  return request;
}

/** Without the subscriptions nothing would ever leave the loading state: show errors with a retry. */
function reportUnavailableSync(): void {
  if (useAuthStore.getState().firebaseUser) {
    useProfileStore.setState({ profileLoading: false, profileLoadError: true });
  }
  if (!usePublicHomeStore.getState().owned) {
    useCourseEnrollmentStore.setState({ catalogStatus: 'error', catalogLoading: false });
    useBookingsStore.setState({ instructorCatalogueStatus: 'error' });
  }
}

/**
 * A guest on the public home page gets the subscriptions after the first screen is complete.
 * Everyone else needs them at once.
 */
function useStoreSyncNeeded(): boolean {
  const { pathname } = useLocation();
  const { shouldSyncReviews } = useDataSyncScope();
  const isSignedIn = useAuthStore((state) => state.firebaseUser !== null);
  const fallback = usePublicHomeStore((state) => state.fallback);
  const answered = usePublicHomeStore((state) => state.answered);
  const needsNow =
    pathname !== '/' || isSignedIn || fallback || shouldSyncReviews || !isPublicHomeEnabled();
  // Once started, the subscriptions stay mounted: their hooks handle sign-out and navigation.
  const [needed, setNeeded] = useState(() => needsNow || hadSession());

  useEffect(() => {
    if (needed) return;
    if (needsNow) return setNeeded(true);
    if (answered) return whenPageIsQuiet(() => setNeeded(true));
  }, [answered, needed, needsNow]);

  return needed || needsNow;
}

/** Owns the session and the guest catalogue, and mounts the remaining subscriptions on demand. */
export function StoreSyncHost() {
  const { pathname } = useLocation();
  useSessionSync();
  // Guest LIVE home only. While it owns the catalogue, the callables stay off.
  const publicHomeOwnsCatalogue = usePublicHomeSync(pathname === '/');
  useCatalogueCourses();

  const needed = useStoreSyncNeeded();
  const [module, setModule] = useState(() => loadedModule);
  const [onlineAttempt, setOnlineAttempt] = useState(0);
  const firebaseUserId = useAuthStore((state) => state.firebaseUser?.uid);
  const profileRetry = useProfileStore((state) => state.profileRefreshNonce);
  const coursesRetry = useCoursesStore((state) => state.publicCoursesRetryNonce);
  const instructorsRetry = useBookingsStore((state) => state.instructorCatalogueRetryNonce);

  useEffect(() => {
    if (!needed || module) return;
    let active = true;
    void loadStoreSync().then(
      (loaded) => {
        if (active) setModule(loaded);
      },
      (error: unknown) => {
        logger.error('Account subscriptions failed to load:', error);
        if (active) reportUnavailableSync();
      }
    );
    const onOnline = () => setOnlineAttempt((attempt) => attempt + 1);
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
    };
  }, [
    coursesRetry,
    firebaseUserId,
    instructorsRetry,
    module,
    needed,
    onlineAttempt,
    profileRetry,
    publicHomeOwnsCatalogue,
  ]);

  if (!module || !needed) return null;
  return <module.StoreSync publicHomeOwnsCatalogue={publicHomeOwnsCatalogue} />;
}
