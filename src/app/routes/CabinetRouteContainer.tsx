import React, { useCallback, useMemo } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useLanguage } from '../../app/providers/LanguageContext';
import { CABINET_TABS } from '../../lib/workspaceRoutes';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { PersonalCabinet } from '../../features/profile/cabinet';
import { useProfileStore } from '../../features/profile/profileStore';
import { useBookingsStore } from '../../features/bookings/bookingsStore';
import { useCoursesStore } from '../../features/courses/coursesStore';
import { useSettingsStore } from '../../features/settings/settingsStore';
import { useWalletStore } from '../../features/wallet/walletStore';
import { useUiStore } from '../../features/shell/uiStore';
import type { AppRoutesProps } from './routeTypes';
import {
  deriveCancellationIdempotencyKey,
  presentCanonicalCommandErrorWithContext,
  resolveLessonBookingClientExercisedCapability,
  resolveLessonBookingCommandRefreshStrategy,
  selectLessonBookingItems,
  useLessonBookingCommands,
  useLessonBookingStore,
  type ManagedParticipantOption,
} from '../../features/lesson-bookings';
import { useManagedParticipantsStore } from '../../features/lesson-bookings/managedParticipantsStore';
import {
  buildMixedCabinetSessionItems,
  deriveRequestCancellationIdempotencyKey,
  deriveWithdrawEnrollmentIdempotencyKey,
  resolveCourseEnrollmentClientExercisedCapability,
  selectCourseEnrollmentItems,
  useCourseEnrollmentCommands,
  useCourseEnrollmentStore,
} from '../../features/course-enrollments';
import { useNotifications } from '../../features/notifications';
import type { Review } from '../../types';
import { createCanonicalInstructorReview } from '../../features/reviews';
import {
  presentCabinetCancellationNotifications,
  type CabinetCancellationCommandResult,
} from '../../features/student-cabinet/cabinetCancellationOutcome';
import { presentCancellationError } from '../../features/student-cabinet/presentCancellationError';
import { useAccountCourseSessionStore } from '../../features/course-enrollments/accountCourseSessionStore';
import { refreshAccountCourseSessions } from '../../features/course-enrollments/useAccountCourseSessionSync';

const NO_MANAGED_PARTICIPANTS: readonly ManagedParticipantOption[] = [];

/** Connects personal cabinet UI to profile, bookings, courses, wallet and UI state. */
export const CabinetRouteContainer: React.FC<AppRoutesProps> = ({
  resortData,
  setIsFahrenheit,
  onSignOut,
}) => {
  const { tab } = useParams<{ tab?: string }>();
  const { t } = useLanguage();
  const { addNotification } = useNotifications();
  const userProfile = useProfileStore((state) => state.userProfile);
  const usersList = useProfileStore((state) => state.usersList);
  const dismissedReviewIds = useProfileStore((state) => state.dismissedReviewIds);
  const activityLogs = useProfileStore((state) => state.activityLogs);
  const lessonBookings = useLessonBookingStore(selectLessonBookingItems);
  const courseEnrollments = useCourseEnrollmentStore(selectCourseEnrollmentItems);
  // Loaded by the cabinet shell for the participant switcher; no extra read here.
  const managedParticipants = useManagedParticipantsStore((state) =>
    state.accountId === userProfile?.uid ? state.participants : NO_MANAGED_PARTICIPANTS
  );
  const accountCourseEnrollments = useAccountCourseSessionStore((state) => state.items);
  const accountCourseSessionError = useAccountCourseSessionStore((state) => state.error);
  const reviews = useBookingsStore((state) => state.reviews);
  const reviewBookingStates = useBookingsStore((state) => state.reviewBookingStates);
  const instructors = useBookingsStore((state) => state.instructors);
  const courses = useCoursesStore((state) => state.courses);
  const walletLedgerEntries = useWalletStore((state) => state.walletLedgerEntries);
  const skillConfig = useSettingsStore((state) => state.skillConfig);
  const skillConfigConfirmed = useSettingsStore(
    (state) => state.secondaryReads.skillConfig.confirmed
  );
  const achievementsConfig = useSettingsStore((state) => state.achievementsConfig);
  const handleDismissReview = useProfileStore((state) => state.handleDismissReview);
  const handleToggleSkillToday = useProfileStore((state) => state.handleToggleSkillToday);
  const handlePinSkillsToday = useProfileStore((state) => state.handlePinSkillsToday);
  const handleToggleTodayTaskComplete = useProfileStore(
    (state) => state.handleToggleTodayTaskComplete
  );
  const handleAddCustomTodayTask = useProfileStore((state) => state.handleAddCustomTodayTask);
  const handleRemoveTodayTask = useProfileStore((state) => state.handleRemoveTodayTask);
  const handleUpdateProfile = useProfileStore((state) => state.handleUpdateProfile);
  const handleAddReview = useCallback(
    async (review: Omit<Review, 'id' | 'userId' | 'userName' | 'userAvatar' | 'date'>) => {
      if (!userProfile || !review.bookingId) return;
      const booking = lessonBookings.find((item) => item.bookingId === review.bookingId);
      const exercisedCapability = booking
        ? resolveLessonBookingClientExercisedCapability(booking)
        : undefined;
      if (!exercisedCapability) {
        throw new Error('Review is not authorized for this booking.');
      }
      await createCanonicalInstructorReview({
        accountId: userProfile.uid,
        bookingId: review.bookingId,
        rating: review.rating,
        comment: review.comment,
        exercisedCapability,
      });
    },
    [lessonBookings, userProfile]
  );
  // Post-command refresh is surface-aware: only the History route renders rows
  // beyond account_hot, so only it pays for the account_history read.
  const { pathname } = useLocation();
  const refreshLessonBookingsAfterCommand = useMemo(
    () => resolveLessonBookingCommandRefreshStrategy({ pathname, accountId: userProfile?.uid }),
    [pathname, userProfile?.uid]
  );
  const { requestCancellation, refetchAccountHotBookings } = useLessonBookingCommands({
    accountId: userProfile?.uid,
    refresh: refreshLessonBookingsAfterCommand,
  });
  const {
    requestCancellation: requestCourseCancellation,
    withdrawEnrollment,
    refetchAccountHotEnrollments,
  } = useCourseEnrollmentCommands(userProfile?.uid);
  const setSelectedCourseForDetails = useUiStore((state) => state.setSelectedCourseForDetails);
  const setSelectedCourseForAuth = useUiStore((state) => state.setSelectedCourseForAuth);
  const setSelectedInstructor = useUiStore((state) => state.setSelectedInstructor);
  const setReviewsInstructor = useUiStore((state) => state.setReviewsInstructor);

  const sessionItems = useMemo(
    () => buildMixedCabinetSessionItems({ lessonBookings, courseEnrollments }),
    [lessonBookings, courseEnrollments]
  );
  const accountSessionItems = useMemo(
    () =>
      buildMixedCabinetSessionItems({
        lessonBookings,
        courseEnrollments: accountCourseEnrollments,
      }),
    [lessonBookings, accountCourseEnrollments]
  );

  const notifyCancellationOutcome = useCallback(
    (entityKind: 'lesson' | 'course', outcome: CabinetCancellationCommandResult) => {
      for (const notification of presentCabinetCancellationNotifications(entityKind, outcome)) {
        addNotification(
          notification.type,
          t(notification.titleKey as never),
          t(notification.messageKey as never)
        );
      }
    },
    [addNotification, t]
  );

  const handleCanonicalCancel = useCallback(
    async (bookingId: string, _reason?: string) => {
      const booking = lessonBookings.find((item) => item.bookingId === bookingId);
      if (!booking) {
        addNotification('warning', t('requestFailed'), t('cancelStatusChanged'));
        throw new Error('Lesson booking is no longer available for cancellation.');
      }
      const exercisedCapability = resolveLessonBookingClientExercisedCapability(booking);
      if (!exercisedCapability) {
        addNotification('warning', t('requestFailed'), t('cancelStatusChanged'));
        throw new Error('Lesson booking cancellation is no longer authorized.');
      }
      try {
        const outcome = await requestCancellation({
          bookingId: booking.bookingId,
          expectedRevision: booking.revision,
          idempotencyKey: deriveCancellationIdempotencyKey(booking.bookingId, booking.revision),
          exercisedCapability,
        });
        notifyCancellationOutcome('lesson', outcome);
      } catch (error) {
        const presented = presentCancellationError(error, t as (key: string) => string);
        if (presented.shouldRefresh) {
          await refetchAccountHotBookings?.().catch(() => undefined);
          addNotification('warning', t('requestFailed'), presented.message);
        } else {
          addNotification('error', t('requestFailed'), presented.message);
        }
        throw error;
      }
    },
    [
      addNotification,
      lessonBookings,
      notifyCancellationOutcome,
      refetchAccountHotBookings,
      requestCancellation,
      t,
    ]
  );

  const handleCourseWithdraw = useCallback(
    async (enrollmentId: string) => {
      const enrollment = courseEnrollments.find((item) => item.enrollmentId === enrollmentId);
      if (!enrollment?.authorizedActions.canWithdraw) return;
      try {
        await withdrawEnrollment({
          enrollmentId: enrollment.enrollmentId,
          expectedRevision: enrollment.revision,
          idempotencyKey: deriveWithdrawEnrollmentIdempotencyKey(
            enrollment.enrollmentId,
            enrollment.revision
          ),
          exercisedCapability: resolveCourseEnrollmentClientExercisedCapability(
            managedParticipants,
            enrollment.participantId
          ),
        });
        addNotification(
          'success',
          t('courseCancellationWithdrawn'),
          t('courseCancellationWithdrawnDesc')
        );
      } catch (error) {
        const presented = presentCanonicalCommandErrorWithContext(error, {
          t: t as (key: string) => string,
        });
        if (presented.shouldRefresh) {
          await refetchAccountHotEnrollments?.();
          addNotification('warning', t('requestFailed'), presented.message);
          return;
        }
        addNotification('error', t('requestFailed'), presented.message);
      }
    },
    [
      addNotification,
      courseEnrollments,
      managedParticipants,
      refetchAccountHotEnrollments,
      t,
      withdrawEnrollment,
    ]
  );

  const handleCourseCancellationRequest = useCallback(
    async (enrollmentId: string) => {
      const enrollment = courseEnrollments.find((item) => item.enrollmentId === enrollmentId);
      if (!enrollment?.authorizedActions.canRequestCancellation) {
        addNotification('warning', t('requestFailed'), t('cancelStatusChanged'));
        throw new Error('Course enrollment is no longer available for cancellation.');
      }
      try {
        const outcome = await requestCourseCancellation({
          enrollmentId: enrollment.enrollmentId,
          expectedRevision: enrollment.revision,
          idempotencyKey: deriveRequestCancellationIdempotencyKey(
            enrollment.enrollmentId,
            enrollment.revision
          ),
          exercisedCapability: resolveCourseEnrollmentClientExercisedCapability(
            managedParticipants,
            enrollment.participantId
          ),
        });
        notifyCancellationOutcome('course', outcome);
      } catch (error) {
        const presented = presentCancellationError(error, t as (key: string) => string);
        if (presented.shouldRefresh) {
          await refetchAccountHotEnrollments?.().catch(() => undefined);
          addNotification('warning', t('requestFailed'), presented.message);
        } else {
          addNotification('error', t('requestFailed'), presented.message);
        }
        throw error;
      }
    },
    [
      addNotification,
      courseEnrollments,
      managedParticipants,
      notifyCancellationOutcome,
      refetchAccountHotEnrollments,
      requestCourseCancellation,
      t,
    ]
  );

  if (tab && !CABINET_TABS.includes(tab as (typeof CABINET_TABS)[number])) {
    return <Navigate to="/cabinet" replace />;
  }

  return (
    <ErrorBoundary>
      <div className="w-full min-w-0">
        {userProfile && tab && tab !== 'home' && accountCourseSessionError && (
          <div role="alert" className="mb-4 flex items-center gap-3">
            <span>{t('requestFailed')}</span>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void refreshAccountCourseSessions().catch(() => undefined)}
            >
              {t('retry')}
            </button>
          </div>
        )}
        {userProfile && (
          <PersonalCabinet
            userProfile={userProfile}
            bookings={lessonBookings}
            courseEnrollments={courseEnrollments}
            sessionItems={sessionItems}
            accountSessionItems={accountSessionItems}
            reviews={reviews}
            reviewBookingStates={reviewBookingStates}
            dismissedReviewIds={dismissedReviewIds}
            onDismissReview={handleDismissReview}
            onCancel={handleCanonicalCancel}
            onCourseWithdraw={handleCourseWithdraw}
            onCourseRequestCancellation={handleCourseCancellationRequest}
            onAddReview={handleAddReview}
            onToggleSkillToday={skillConfigConfirmed ? handleToggleSkillToday : undefined}
            onPinSkillsToday={
              skillConfigConfirmed
                ? (skillItemIds) => handlePinSkillsToday(skillItemIds, skillConfig.items)
                : undefined
            }
            onToggleTodayTaskComplete={handleToggleTodayTaskComplete}
            onAddCustomTodayTask={handleAddCustomTodayTask}
            onRemoveTodayTask={handleRemoveTodayTask}
            onSignOut={onSignOut}
            onUpdateProfile={handleUpdateProfile}
            courses={courses}
            instructors={instructors}
            usersList={usersList}
            skillConfig={skillConfig}
            achievementsConfig={achievementsConfig}
            activityLogs={activityLogs}
            walletLedgerEntries={walletLedgerEntries}
            onViewCourseDetails={setSelectedCourseForDetails}
            onRequireCourseAuth={setSelectedCourseForAuth}
            onBookInstructor={setSelectedInstructor}
            onViewInstructorReviews={setReviewsInstructor}
            resortSnapshot={resortData.presentation}
            onToggleTemperatureUnit={() => setIsFahrenheit(!resortData.isFahrenheit)}
          />
        )}
      </div>
    </ErrorBoundary>
  );
};
