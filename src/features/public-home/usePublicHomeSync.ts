import { useEffect, useLayoutEffect } from 'react';
import { PUBLIC_HOME_PATH, PublicHomeSchema, type PublicHome } from '@ski-academy/shared-domain';
import { app, auth, db, doc, onSnapshot } from '../../infrastructure/firebase';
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

  useEffect(() => {
    if (!owned) return;
    const projectId = app.options.projectId ?? 'unknown';
    let active = true;
    let current: PublicHome | undefined;
    let confirmed = false;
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
      if (isCurrent() && !confirmed) waitForAnswer();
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
    window.addEventListener('online', onOnline);
    waitForAnswer();

    const unsubscribe = onSnapshot(
      doc(db, PUBLIC_HOME_PATH),
      { includeMetadataChanges: true },
      (snapshot) => {
        // An offline client reports a missing document from its empty cache.
        if (!isCurrent() || snapshot.metadata.fromCache) return;
        if (!snapshot.exists()) return switchToCallables('missing', true);
        const parsed = PublicHomeSchema.safeParse(snapshot.data());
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
      },
      (error) => switchToCallables((error as { code?: string }).code ?? 'error', false)
    );

    return () => {
      active = false;
      clearTimeout(answerTimer);
      clearTimeout(startTimer);
      window.removeEventListener('online', onOnline);
      unsubscribe();
    };
  }, [authGeneration, coursesRetry, instructorsRetry, owned]);

  return owned;
}
