import { useEffect, useLayoutEffect } from 'react';
import { PUBLIC_HOME_PATH, PublicHomeSchema, type PublicHome } from '@ski-academy/shared-domain';
import {
  app,
  auth,
  discardPublicDocument,
  takePublicDocument,
} from '../../infrastructure/firebase';
import { whenPageIsQuiet } from '../../lib/whenPageIsQuiet';
import { logger } from '../../shared';
import { useAuthStore } from '../auth/authStore';
import { useBookingsStore } from '../bookings/bookingsStore';
import { useCourseEnrollmentStore } from '../course-enrollments/courseEnrollmentStore';
import { mapCourseCatalogReadModelToOperationalState } from '../course-enrollments/courseEnrollmentViewModel';
import { useCoursesStore } from '../courses/coursesStore';
import { clearPublicHomeCache, readPublicHomeCache, writePublicHomeCache } from './publicHomeCache';
import { toCatalogRecord, toInstructors, toRatingSummaries } from './publicHomeMapping';
import { isPublicHomeEnabled, usePublicHomeStore } from './publicHomeStore';

/** After this wait without a server answer the callables take over. */
export const PUBLIC_HOME_TIMEOUT_MS = 4_000;
const MAX_TIMER_MS = 24 * 60 * 60 * 1000;

function applyCourses(home: PublicHome, confirmed: boolean): void {
  const state = useCourseEnrollmentStore.getState();
  const now = new Date();
  const records = home.courses.map((course) => toCatalogRecord(course, home.updatedAt, now));
  useCourseEnrollmentStore.setState({
    catalogRecords: records,
    // A course missing from the projection disappears. A card just refreshed by a
    // booking command stays until the projection reaches the same revision.
    catalogByCourseId: new Map(
      records.map((record) => {
        const next = mapCourseCatalogReadModelToOperationalState(record);
        const current = state.catalogByCourseId.get(record.courseId);
        return [
          record.courseId as string,
          confirmed && current && current.revision > next.revision ? current : next,
        ] as const;
      })
    ),
    catalogPage: undefined,
    catalogLoading: !confirmed,
    // Cached cards are visible, but enrollment stays closed until the server answers.
    catalogStatus: confirmed ? 'ready' : 'loading',
  });
}

function applyInstructors(home: PublicHome): void {
  useBookingsStore.getState().setRatedInstructors(toInstructors(home), toRatingSummaries(home));
  useBookingsStore.setState({ instructorCatalogueStatus: 'ready' });
}

function clearCatalogue(): void {
  useCourseEnrollmentStore.setState({
    catalogRecords: [],
    catalogByCourseId: new Map(),
    catalogPage: undefined,
    catalogStatus: 'loading',
  });
  useBookingsStore.getState().setRatedInstructors([], {});
  useBookingsStore.setState({ instructorCatalogueStatus: 'loading' });
}

/**
 * Loads courses, instructors and ratings of the guest home page from one public
 * document. Returns true while it owns the catalogue; the callers then keep the
 * callables off, so the two mechanisms never run together.
 */
export function usePublicHomeSync(isHomePath: boolean): boolean {
  const authLoading = useAuthStore((state) => state.authLoading);
  const firebaseUserId = useAuthStore((state) => state.firebaseUser?.uid);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const fallback = usePublicHomeStore((state) => state.fallback);
  const coursesRetry = useCoursesStore((state) => state.publicCoursesRetryNonce);
  const instructorsRetry = useBookingsStore((state) => state.instructorCatalogueRetryNonce);
  const owned = isPublicHomeEnabled() && isHomePath && !authLoading && !firebaseUserId && !fallback;

  useLayoutEffect(() => {
    usePublicHomeStore.setState({ owned });
    return () => usePublicHomeStore.setState({ owned: false });
  }, [owned]);

  // The early request was a guess. Nobody will take it for an account or another page.
  useEffect(() => {
    if (!authLoading && !owned) discardPublicDocument(PUBLIC_HOME_PATH);
  }, [authLoading, owned]);

  useEffect(() => {
    if (!owned) return;
    const projectId = app.options.projectId ?? 'unknown';
    let active = true;
    let current: PublicHome | undefined;
    let confirmed = false;
    let read: AbortController | undefined;
    let answerTimer: ReturnType<typeof setTimeout> | undefined;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const isCurrent = () => {
      const state = useAuthStore.getState();
      return (
        active &&
        !auth.currentUser &&
        !state.authLoading &&
        !state.firebaseUser &&
        state.authGeneration === authGeneration
      );
    };

    /** Closes enrollment at the moment a course starts, without another read. */
    const scheduleNextStart = () => {
      clearTimeout(startTimer);
      const now = Date.now();
      const next = Math.min(
        ...(current?.courses ?? [])
          .map((course) => course.startAt.seconds * 1_000 + course.startAt.nanoseconds / 1e6)
          .filter((startsAt) => startsAt > now)
      );
      if (!Number.isFinite(next)) return;
      startTimer = setTimeout(
        () => {
          if (!isCurrent() || !current || !confirmed) return;
          applyCourses(current, true);
          scheduleNextStart();
        },
        Math.min(next - now + 50, MAX_TIMER_MS)
      );
    };

    const switchToCallables = (reason: string, dropData: boolean) => {
      if (!isCurrent()) return;
      active = false;
      // From here on the callables own the catalogue: the projection must not be requested.
      read?.abort();
      clearTimeout(answerTimer);
      logger.warn(`Public home projection is unavailable (${reason}); using the callables`);
      if (dropData) {
        clearPublicHomeCache(projectId);
        clearCatalogue();
      }
      usePublicHomeStore.setState({ fallback: true });
    };

    const waitForAnswer = () => {
      clearTimeout(answerTimer);
      answerTimer = setTimeout(() => {
        if (!isCurrent() || confirmed) return;
        if (navigator.onLine !== false) return switchToCallables('timeout', false);
        // The callables need the network too: report the error and keep listening.
        useCourseEnrollmentStore.setState({ catalogStatus: 'error', catalogLoading: false });
        if (!current) useBookingsStore.setState({ instructorCatalogueStatus: 'error' });
      }, PUBLIC_HOME_TIMEOUT_MS);
    };
    const onOnline = () => {
      if (!isCurrent()) return;
      if (confirmed) return startRealtime();
      waitForAnswer();
      readOnce();
    };

    // A callable response of the previous owner must not overwrite the projection.
    useCourseEnrollmentStore.setState((state) => ({
      catalogRequestGeneration: state.catalogRequestGeneration + 1,
      catalogPage: undefined,
      catalogLoading: true,
      catalogStatus: 'loading',
    }));
    current = readPublicHomeCache(projectId);
    if (current) {
      applyCourses(current, false);
      applyInstructors(current);
    }

    /** `undefined` means the server confirmed that the document does not exist. */
    const receive = (data: Record<string, unknown> | undefined) => {
      if (!isCurrent()) return;
      if (data === undefined) return switchToCallables('missing', true);
      const parsed = PublicHomeSchema.safeParse(data);
      if (!parsed.success) return switchToCallables('invalid', true);
      clearTimeout(answerTimer);
      if (confirmed && current?.revision === parsed.data.revision) return;
      // The server always wins: after a rebuild its revision may even be lower.
      confirmed = true;
      current = parsed.data;
      applyCourses(current, true);
      applyInstructors(current);
      writePublicHomeCache(projectId, current);
      scheduleNextStart();
      usePublicHomeStore.setState({ answered: true });
    };

    let realtime: 'off' | 'loading' | 'on' | 'answered' = 'off';
    let stopRealtime: (() => void) | undefined;
    let cancelQuietStart: (() => void) | undefined;
    const startRealtime = () => {
      if (!isCurrent() || realtime !== 'off') return;
      realtime = 'loading';
      void import('./publicHomeRealtime').then(
        ({ watchPublicHome }) => {
          if (!isCurrent()) return;
          realtime = 'on';
          stopRealtime = watchPublicHome(
            (data) => {
              realtime = 'answered';
              receive(data);
            },
            (code) => switchToCallables(code, false)
          );
        },
        (error: unknown) => {
          realtime = 'off';
          logger.warn('Realtime updates of the public home are not loaded yet', error);
        }
      );
    };
    // One small request paints the catalogue; the SDK then keeps the same document up to date.
    const readOnce = () => {
      // One request at a time: the answer of a replaced one may be older.
      read?.abort();
      const { signal } = (read = new AbortController());
      void takePublicDocument(PUBLIC_HOME_PATH, signal).then(
        (document) => {
          if (signal.aborted || !isCurrent() || realtime === 'answered') return;
          receive(document.exists ? document.data : undefined);
          if (confirmed) cancelQuietStart = whenPageIsQuiet(startRealtime);
        },
        // Not an answer about the document: the listener or the timeout decides.
        () => {
          if (!signal.aborted) startRealtime();
        }
      );
    };
    window.addEventListener('online', onOnline);
    waitForAnswer();
    readOnce();

    return () => {
      active = false;
      read?.abort();
      clearTimeout(answerTimer);
      clearTimeout(startTimer);
      window.removeEventListener('online', onOnline);
      cancelQuietStart?.();
      stopRealtime?.();
    };
  }, [authGeneration, coursesRetry, instructorsRetry, owned]);

  return owned;
}
