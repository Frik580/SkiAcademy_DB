import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useCanonicalAccountProvisioningSync } from '../features/auth/sync/useCanonicalAccountProvisioningSync';
import { useSettingsSync } from '../features/settings/sync/useSettingsSync';
import { useBookingsSync } from '../features/bookings/sync/useBookingsSync';
import { useLessonBookingReadSync } from '../features/lesson-bookings/useLessonBookingReadSync';
import { useAccountParticipantLessonStatsSync } from '../features/lesson-bookings/useAccountParticipantLessonStatsSync';
import {
  useCourseCatalogReadSync,
  useCourseEnrollmentReadSync,
  useGuestCourseEnrollmentReadSync,
} from '../features/course-enrollments/useCourseEnrollmentReadSync';
import { useBookingCollaborationReadSync } from '../features/booking-collaboration/useBookingCollaborationReadSync';
import { useCoursesSync } from '../features/courses/sync/useCoursesSync';
import { useNotificationsSync } from '../features/notifications/sync/useNotificationsSync';
import { useWalletSync } from '../features/wallet/sync/useWalletSync';
import { useProfileActivitySync } from '../features/profile/sync/useProfileActivitySync';
import { useCurrentUserProfileSync } from '../features/profile/sync/useCurrentUserProfileSync';
import { useUsersSync } from '../features/profile/sync/useUsersSync';
import { useParticipantProgressSync } from '../features/participant-progress';
import { shouldSyncAccountCourseEnrollments } from './accountCourseEnrollmentSync';
import {
  shouldSyncAccountLessonBookings,
  shouldSyncAccountLessonHistory,
  shouldSyncAccountParticipantLessonStats,
} from './accountLessonBookingSync';
import { useAuthStore } from '../features/auth/authStore';
import { useAccountCourseSessionSync } from '../features/course-enrollments/useAccountCourseSessionSync';
import {
  discardPreloadedManagedParticipants,
  preloadManagedParticipants,
} from '../features/lesson-bookings/useManagedParticipants';
import { useProfileStore } from '../features/profile/profileStore';
import { readableAccountId } from '../features/profile/readableAccount';
import { useCabinetReadParticipantId } from '../features/student-cabinet/useCabinetReadParticipantId';

/**
 * Subscriptions and command-backed reads that need the Firestore SDK. They live in their own chunk,
 * mounted by `StoreSyncHost`; the session and the public home projection do not wait for them.
 */
export const useStoreSync = (publicHomeOwnsCatalogue: boolean) => {
  const location = useLocation();
  const firebaseUser = useAuthStore((state) => state.firebaseUser);
  const authLoading = useAuthStore((state) => state.authLoading);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const userProfile = useProfileStore((state) => state.userProfile);
  const readyAccountId = useProfileStore((state) => readableAccountId(state, firebaseUser?.uid));
  // Hydrate account_hot only on surfaces that render current/upcoming lessons.
  // History ownership is separate (History + Journey) so Training/Profile/etc.
  // never poll account_hot.
  const isCustomerCanonicalLessonHotPath = shouldSyncAccountLessonBookings({
    pathname: location.pathname,
    accountId: readyAccountId,
  });
  const isCustomerCanonicalLessonHistoryPath = shouldSyncAccountLessonHistory({
    pathname: location.pathname,
    accountId: readyAccountId,
  });
  const isCustomerCanonicalLessonPath =
    isCustomerCanonicalLessonHotPath || isCustomerCanonicalLessonHistoryPath;
  const isParticipantLessonStatsPath = shouldSyncAccountParticipantLessonStats({
    pathname: location.pathname,
    accountId: readyAccountId,
  });
  // Hydrate account course enrollments on `/` and `/cabinet*` for any signed-in
  // account. Do not gate on role/instructorId — that left Arsenii-style admin /
  // dual-role accounts with an empty enrollment store and an active enroll CTA.
  const isCustomerCanonicalCoursePath = shouldSyncAccountCourseEnrollments({
    pathname: location.pathname,
    accountId: readyAccountId,
  });
  const isPublicCatalogPath = location.pathname === '/' || location.pathname.startsWith('/cabinet');
  const isCabinetPath = location.pathname.startsWith('/cabinet');
  const selectedCourseParticipantId = useCabinetReadParticipantId(
    isCabinetPath ? readyAccountId : undefined
  );
  const isInstructorCollaborationPath =
    location.pathname === '/instructor' && Boolean(readyAccountId && userProfile?.instructorId);

  useEffect(() => {
    if (!isCabinetPath || !readyAccountId) return;
    void preloadManagedParticipants(readyAccountId);
    return discardPreloadedManagedParticipants;
  }, [isCabinetPath, readyAccountId]);
  useCurrentUserProfileSync();
  useCanonicalAccountProvisioningSync();
  useUsersSync();
  useSettingsSync();
  // While the projection owns the guest catalogue, the callables below stay off.
  useBookingsSync(publicHomeOwnsCatalogue);
  useLessonBookingReadSync(
    isCustomerCanonicalLessonPath,
    readyAccountId,
    isCustomerCanonicalLessonHistoryPath,
    isCustomerCanonicalLessonHotPath
  );
  useAccountParticipantLessonStatsSync(isParticipantLessonStatsPath, readyAccountId);
  // First: the enrollments of the selected Participant are taken from this read while it runs.
  useAccountCourseSessionSync(
    isCabinetPath && Boolean(readyAccountId),
    readyAccountId,
    authGeneration
  );
  useCourseEnrollmentReadSync(
    isCustomerCanonicalCoursePath,
    readyAccountId,
    selectedCourseParticipantId
  );
  useGuestCourseEnrollmentReadSync(!authLoading && !firebaseUser && isPublicCatalogPath);
  useCourseCatalogReadSync(isPublicCatalogPath && !publicHomeOwnsCatalogue);
  useBookingCollaborationReadSync({
    customerEnabled: isCustomerCanonicalLessonHotPath,
    instructorEnabled: isInstructorCollaborationPath,
    accountId: readyAccountId,
    instructorId: userProfile?.instructorId,
  });
  useCoursesSync(isPublicCatalogPath);
  useNotificationsSync();
  useWalletSync();
  useProfileActivitySync();
  useParticipantProgressSync();
};
