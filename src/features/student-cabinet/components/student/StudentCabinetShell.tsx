import { useSchoolTimeZone } from '../../../settings/schoolTimeZone';
import { useCabinetSessionNow } from './useCabinetSessionNow';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Booking,
  Course,
  Instructor,
  Review,
  UserProfile,
  ActivityLog,
  WalletLedgerEntry,
} from '../../../../types';
import { cabinetItemToLegacyPresentation } from '../../../../features/lesson-bookings/mergeCabinetBookings';
import {
  SkillConfig,
  DEFAULT_SKILL_CONFIG,
  calculateSkillProgress,
} from '../../../../domain/achievements';
import { AchievementsConfig } from '../../../../domain/achievements';
import { cabinetPathForTab, parseCabinetTabParam } from '../../../../lib/workspaceRoutes';
import { StudentCabinetHome } from './StudentCabinetHome';
import { hasTrainingTodayFromSessions } from '../../../course-enrollments/sessionScheduleHelpers';
import { toCabinetParticipantAvatarItems } from '../../cabinetParticipantAvatarSwitcherContract';
import { StudentHistoryPanel } from './StudentHistoryPanel';
import { StudentCoachPanel, type CoachNavigation } from './StudentCoachPanel';
import { useCoachLessonHistoryHydration } from '../../useCoachLessonHistoryHydration';
import { BookInstructorPickerModal } from './BookInstructorPickerModal';
import {
  StudentCalendarPanel,
  StudentCoursesPanel,
  StudentDevelopmentPanel,
  StudentTrainingPanel,
} from './StudentCabinetPanels';
import {
  StudentProfileHubPanel,
  StudentProfilePersonalPanel,
  StudentProfileParticipantsPanel,
  StudentProfileWalletPanel,
  StudentProfileJourneyPanel,
  StudentProfileSkillsPanel,
  StudentProfileCertificatesPanel,
  StudentProfileAchievementsPanel,
  StudentProfileSeasonPanel,
  StudentProfileVideosPanel,
  StudentProfilePreferencesPanel,
} from './StudentProfilePanels';
import { StudentCabinetTabBar, studentCabinetFooterHeight } from './StudentCabinetUI';
import { isProfileTab, resolveStudentBottomNavTab, StudentCabinetTab } from './studentCabinetUtils';
import { StudentCabinetResortSnapshot } from './StudentHomeBottomSections';
import { useManagedParticipants } from '../../../lesson-bookings/useManagedParticipants';
import { ParticipantPicker } from '../../../participants/components/ParticipantPicker';
import { shouldShowParticipantPicker } from '../../../participants/participantSelectionState';
import {
  applyParticipantProgressToProfile,
  selectCabinetProgressView,
  useParticipantProgressStore,
} from '../../../participant-progress';
import { useProfileStore } from '../../../profile/profileStore';
import { readableAccountId } from '../../../profile/readableAccount';
import { applyParticipantTodayChecklistToProfile } from '../../participantTodayChecklist';
import { useCabinetProgressParticipantSelection } from '../../useCabinetProgressParticipantSelection';
import { useCabinetReadParticipantId } from '../../useCabinetReadParticipantId';
import { isCabinetContentPending } from '../../cabinetProgressParticipantSelection';
import { useCoachParticipantProgress } from '../../useCoachParticipantProgress';
import {
  filterCabinetCourseDaysForParticipant,
  filterEnrollmentsForParticipant,
} from '../../../course-enrollments';
import {
  useSelectedParticipantLessonFeedback,
  togglePresentedParticipantLessonFeedbackItem,
} from '../../useSelectedParticipantLessonFeedback';
import {
  accountReviewEvidenceFromCanonicalPresentation,
  useSelectedParticipantAchievementsRecorder,
} from '../../../participant-achievements';
import { usePresentedParticipantAchievements } from '../../../participant-achievements/usePresentedParticipantAchievements';
import { useSettingsStore } from '../../../settings/settingsStore';
import { useStudentCabinetTranslations } from './useStudentCabinetTranslations';
import type { StudentBooking } from './studentCabinetContracts';

const getSwipeNeighborSequence = (
  currentTab: StudentCabinetTab,
  instructorPickerOpen: boolean
): { prevTab: StudentCabinetTab | 'book' | null; nextTab: StudentCabinetTab | 'book' | null } => {
  if (instructorPickerOpen) {
    return { prevTab: 'settings', nextTab: null };
  }

  if (isProfileTab(currentTab) && currentTab !== 'settings') {
    return { prevTab: 'settings', nextTab: null };
  }
  if (currentTab === 'history') {
    return { prevTab: 'settings', nextTab: null };
  }
  if (currentTab === 'development' || currentTab === 'calendar' || currentTab === 'courses') {
    return { prevTab: 'home', nextTab: 'coach' };
  }
  if (currentTab === 'instructors') {
    return { prevTab: 'training', nextTab: 'settings' };
  }

  const bottomTab = resolveStudentBottomNavTab(currentTab);
  const sequence: (StudentCabinetTab | 'book')[] = [
    'home',
    'training',
    'coach',
    'settings',
    'book',
  ];
  const currentIndex = sequence.indexOf(bottomTab);
  if (currentIndex === -1) return { prevTab: null, nextTab: null };

  const prevTab = currentIndex > 0 ? sequence[currentIndex - 1] : null;
  const nextTab = currentIndex < sequence.length - 1 ? sequence[currentIndex + 1] : null;

  return { prevTab, nextTab };
};

export interface StudentCabinetShellProps {
  userProfile: UserProfile;
  bookings: readonly import('./studentCabinetContracts').StudentBooking[];
  courseEnrollments?: readonly import('../../../../features/course-enrollments').CourseEnrollmentCabinetItem[];
  sessionItems?: readonly import('../../../../features/course-enrollments').CabinetSessionItem[];
  accountSessionItems?: readonly import('../../../../features/course-enrollments').CabinetSessionItem[];
  courses: Course[];
  instructors: Instructor[];
  reviews: Review[];
  activityLogs?: ActivityLog[];
  walletLedgerEntries?: WalletLedgerEntry[];
  skillConfig?: SkillConfig;
  achievementsConfig?: AchievementsConfig;
  dismissedReviewIds?: string[];
  unreviewedCompletedBookings: import('./studentCabinetContracts').StudentBooking[];
  onDismissReview?: (id: string) => void;
  onCancel: (booking: import('./studentCabinetContracts').StudentBooking) => void;
  onChat: (booking: import('./studentCabinetContracts').StudentBooking) => void;
  hasUnreadChat?: (bookingId: string) => boolean;
  onOpenLesson: (booking: import('./studentCabinetContracts').StudentBooking) => void;
  onOpenLessonByBookingId?: (lessonBookingId: string) => void;
  onWriteReview: (booking: import('./studentCabinetContracts').StudentBooking) => void;
  onToggleRecommendation?: (bookingId: string, recommendationId: string, checked: boolean) => void;
  onToggleSkillToday?: (skillItemId: string, pinned: boolean) => void;
  onPinSkillsToday?: (skillItemIds: string[]) => void | Promise<void>;
  onToggleTodayTaskComplete?: (taskId: string, done: boolean) => void;
  onAddCustomTodayTask?: (text: string) => void;
  onRemoveTodayTask?: (
    task: import('../../../../features/student-cabinet/todayChecklist').TodayTaskRef
  ) => void;
  onSignOut: () => void;
  onUpdateProfile?: (data: Partial<UserProfile>) => Promise<void>;
  onLevelBadgeClick: (level?: number) => void;
  onInvalidFile: () => void;
  onUploadSuccess: () => void;
  onUploadError: () => void;
  onViewCourseDetails: (course: Course, enrollmentId?: string) => void;
  onRequireCourseAuth: (course: Course) => void;
  onBookInstructor: (instructor: Instructor) => void;
  onViewInstructorReviews: (instructor: Instructor) => void;
  syncTabWithRoute?: boolean;
  resortSnapshot?: StudentCabinetResortSnapshot;
  onToggleTemperatureUnit?: () => void;
  usersList?: UserProfile[];
  collaborationProposals?: readonly import('../../../../features/booking-collaboration').BookingProposalCabinetItem[];
  onAcceptProposal?: (
    proposal: import('../../../../features/booking-collaboration').BookingProposalCabinetItem
  ) => void | Promise<void>;
  onDeclineProposal?: (
    proposal: import('../../../../features/booking-collaboration').BookingProposalCabinetItem
  ) => void | Promise<void>;
  proposalSubmittingId?: string;
  onWithdrawCancellation?: (
    booking: import('./studentCabinetContracts').StudentBooking
  ) => void | Promise<void>;
  onRescheduleBooking?: (booking: import('./studentCabinetContracts').StudentBooking) => void;
  collaborationSubmittingId?: string;
  onCourseWithdraw?: (enrollmentId: string) => void | Promise<void>;
  onCourseRequestCancellation?: (enrollmentId: string) => void | Promise<void>;
}

export const StudentCabinetShell: React.FC<StudentCabinetShellProps> = (props) => {
  const navigate = useNavigate();
  const { tab: tabParam } = useParams<{ tab?: string }>();
  const routeTab = parseCabinetTabParam(tabParam);
  const [tab, setTab] = useState<StudentCabinetTab>(routeTab);
  const [instructorPickerOpen, setInstructorPickerOpen] = useState(false);
  // Navigation survives participant-keyed data remounts; subscriptions stay isolated.
  const [coachNavigation, setCoachNavigation] = useState<CoachNavigation>({
    view: 'list',
    selectedInstructorId: null,
  });

  useEffect(() => {
    if (props.syncTabWithRoute) {
      setTab(routeTab);
    }
  }, [props.syncTabWithRoute, routeTab]);

  const goToTab = useCallback(
    (next: StudentCabinetTab) => {
      if (props.syncTabWithRoute) {
        navigate(cabinetPathForTab(next));
        return;
      }
      setTab(next);
    },
    [props.syncTabWithRoute, navigate]
  );

  const activeTab = props.syncTabWithRoute ? routeTab : tab;
  useCoachLessonHistoryHydration(
    activeTab === 'coach' || activeTab === 'instructors',
    props.userProfile.uid
  );
  const { t } = useStudentCabinetTranslations();
  const {
    participants,
    loading: participantsLoading,
    error: participantsError,
    reload: reloadParticipants,
  } = useManagedParticipants(props.userProfile.uid);
  const { selectedParticipantId: selectedProgressParticipantId, selectParticipant } =
    useCabinetProgressParticipantSelection({
      accountId: props.userProfile.uid,
      participants,
      loading: participantsLoading,
    });
  const readyAccountId = useProfileStore((state) =>
    readableAccountId(state, props.userProfile.uid)
  );
  const readParticipantId = useCabinetReadParticipantId(readyAccountId);
  useSelectedParticipantLessonFeedback({
    accountId: props.userProfile.uid,
    selectedParticipantId: selectedProgressParticipantId,
    readParticipantId,
    participants,
  });
  const achievementAccountReviews = useMemo(
    () => accountReviewEvidenceFromCanonicalPresentation(props.reviews),
    [props.reviews]
  );
  const { evaluation: selectedAchievementEvaluation } = usePresentedParticipantAchievements({
    selectedParticipantId: selectedProgressParticipantId,
    language: 'ru',
    accountReviews: achievementAccountReviews,
    achievementsConfig: props.achievementsConfig,
    skillConfig: props.skillConfig,
  });
  const achievementSettingsConfirmed = useSettingsStore(
    (state) =>
      state.secondaryReads.achievementsConfig.confirmed &&
      state.secondaryReads.skillConfig.confirmed
  );
  useSelectedParticipantAchievementsRecorder({
    accountId: props.userProfile.uid,
    selectedParticipantId: selectedProgressParticipantId ?? readParticipantId,
    participants,
    evaluation: achievementSettingsConfirmed ? selectedAchievementEvaluation : undefined,
    achievementsConfig: props.achievementsConfig,
  });
  const handleToggleFeedbackItem = useCallback(
    (lessonBookingId: string, itemId: string, completed: boolean) => {
      void togglePresentedParticipantLessonFeedbackItem({
        accountId: props.userProfile.uid,
        lessonBookingId,
        itemId,
        completed,
      }).catch(() => undefined);
    },
    [props.userProfile.uid]
  );
  const openLessonByBookingId = useCallback(
    (lessonBookingId: string) => {
      if (props.onOpenLessonByBookingId) {
        props.onOpenLessonByBookingId(lessonBookingId);
        return;
      }
      const cabinetBooking = props.bookings.find(
        (item) => item.id === lessonBookingId || item.bookingId === lessonBookingId
      );
      if (cabinetBooking) {
        props.onOpenLesson(cabinetBooking);
      }
    },
    [props]
  );
  const progressById = useParticipantProgressStore((state) => state.byId);
  const progressPending = useParticipantProgressStore((state) => !state.loaded && !state.failed);
  const coachProgress = useCoachParticipantProgress(
    selectedProgressParticipantId,
    (activeTab === 'coach' || activeTab === 'instructors') && coachNavigation.view === 'comments'
  );
  const requiresProgressSelection =
    shouldShowParticipantPicker({
      participants,
      loading: participantsLoading,
      error: participantsError,
    }) && participants.length > 1;
  const progressReady = !requiresProgressSelection || Boolean(selectedProgressParticipantId);
  const selectedProgress = selectCabinetProgressView(
    progressById,
    progressReady ? selectedProgressParticipantId : undefined
  );
  const progressProfile = applyParticipantTodayChecklistToProfile(
    applyParticipantProgressToProfile(props.userProfile, selectedProgress),
    selectedProgressParticipantId
  );
  const progressViewKey = selectedProgressParticipantId ?? 'cabinet-progress-unselected';
  const isolatedEnrollments = useMemo(
    () =>
      filterEnrollmentsForParticipant(props.courseEnrollments ?? [], selectedProgressParticipantId),
    [props.courseEnrollments, selectedProgressParticipantId]
  );
  const belongsToSelectedParticipant = useCallback(
    (booking: StudentBooking) =>
      !selectedProgressParticipantId ||
      booking.participantIds.includes(selectedProgressParticipantId),
    [selectedProgressParticipantId]
  );
  const isolatedBookings = useMemo(
    () => props.bookings.filter(belongsToSelectedParticipant),
    [props.bookings, belongsToSelectedParticipant]
  );
  const schoolTimeZone = useSchoolTimeZone();
  const accountSessions = props.accountSessionItems ?? props.sessionItems ?? [];
  const calendarNow = useCabinetSessionNow(
    accountSessions,
    schoolTimeZone.ready ? schoolTimeZone.timeZone : undefined
  );
  const hasAnyParticipantSessionToday =
    schoolTimeZone.ready &&
    hasTrainingTodayFromSessions(accountSessions, calendarNow, schoolTimeZone.timeZone);

  const isolatedSessionItems = useMemo(
    () =>
      filterCabinetCourseDaysForParticipant(
        props.sessionItems ?? [],
        selectedProgressParticipantId
      ).filter((item) => item.kind !== 'lesson' || belongsToSelectedParticipant(item.session)),
    [props.sessionItems, selectedProgressParticipantId, belongsToSelectedParticipant]
  );

  useEffect(() => {
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
      document.querySelector('main')?.scrollTo(0, 0);
    });
  }, [activeTab]);

  const skillProgress = calculateSkillProgress(
    progressProfile.skillScores || {},
    props.skillConfig?.items || DEFAULT_SKILL_CONFIG.items,
    progressProfile.level || 1,
    props.skillConfig?.passPercentage ?? 80
  );

  const legacyBookings = useMemo(
    () =>
      props.bookings.map((booking) =>
        cabinetItemToLegacyPresentation(booking, props.userProfile.uid)
      ),
    [props.bookings, props.userProfile.uid]
  );

  const isolatedLegacyBookings = useMemo(
    () =>
      isolatedBookings.map((booking) =>
        cabinetItemToLegacyPresentation(booking, props.userProfile.uid)
      ),
    [isolatedBookings, props.userProfile.uid]
  );

  const ctx = {
    participantProfiles: toCabinetParticipantAvatarItems(participants, props.userProfile.avatarUrl),
    userProfile: progressProfile,
    participantProgress: selectedProgress,
    selectedParticipantId: selectedProgressParticipantId,
    bookings: isolatedLegacyBookings,
    reviewBookings: legacyBookings,
    sessionItems: isolatedSessionItems,
    hasAnyParticipantSessionToday,
    courses: props.courses,
    instructors: props.instructors,
    reviews: props.reviews,
    activityLogs: props.activityLogs ?? [],
    dismissedReviewIds: props.dismissedReviewIds ?? [],
    skillConfig: props.skillConfig,
    achievementsConfig: props.achievementsConfig,
    onOpenSession: (booking: Booking) => {
      const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
      if (cabinetBooking) props.onChat(cabinetBooking);
    },
    onOpenLesson: (booking: Booking) => {
      const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
      if (cabinetBooking) props.onOpenLesson(cabinetBooking);
    },
    onOpenLessonByBookingId: openLessonByBookingId,
    onWriteReview: (booking: Booking) => {
      const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
      if (cabinetBooking) props.onWriteReview(cabinetBooking);
    },
    onDismissReview: props.onDismissReview,
    onGoToTab: goToTab,
    onOpenDevelopmentSection: () => goToTab('development'),
    onContinueDevelopment: () => goToTab('development'),
    onToggleRecommendation: handleToggleFeedbackItem,
    onToggleSkillToday: props.onToggleSkillToday,
    onPinSkillsToday: props.onPinSkillsToday,
    onToggleTodayTaskComplete: props.onToggleTodayTaskComplete,
    onAddCustomTodayTask: props.onAddCustomTodayTask,
    onRemoveTodayTask: props.onRemoveTodayTask,
    onViewCourseDetails: props.onViewCourseDetails,
    onRequireCourseAuth: props.onRequireCourseAuth,
    onBookInstructor: props.onBookInstructor,
    onViewInstructorReviews: props.onViewInstructorReviews,
    resortSnapshot: props.resortSnapshot,
    onToggleTemperatureUnit: props.onToggleTemperatureUnit,
    usersList: props.usersList ?? [],
    hasUnreadChat: props.hasUnreadChat,
  };

  const panelProps = {
    ...ctx,
    bookings: isolatedBookings,
    onOpenLesson: props.onOpenLesson,
    onChat: props.onChat,
    onWriteReview: props.onWriteReview,
    onCancel: props.onCancel,
    onSignOut: props.onSignOut,
    onUpdateProfile: props.onUpdateProfile,
    onLevelBadgeClick: () => props.onLevelBadgeClick(progressProfile.level || 1),
    skillProgress,
    onToggleSkillToday: props.onToggleSkillToday,
    onPinSkillsToday: props.onPinSkillsToday,
    onToggleTodayTaskComplete: props.onToggleTodayTaskComplete,
    onAddCustomTodayTask: props.onAddCustomTodayTask,
    onRemoveTodayTask: props.onRemoveTodayTask,
    onInvalidFile: props.onInvalidFile,
    onUploadSuccess: props.onUploadSuccess,
    onUploadError: props.onUploadError,
    walletLedgerEntries: props.walletLedgerEntries ?? [],
  };

  useEffect(() => {
    let touchStart: { x: number; y: number; time: number; ignore: boolean } | null = null;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        touchStart = null;
        return;
      }

      const touch = e.touches[0];
      const target = touch.target as HTMLElement | null;

      let ignore = false;

      // Check if inside another modal overlay (not instructor picker)
      const modalOverlay = target?.closest('.ui-modal-overlay, [role="dialog"], [data-modal-open]');
      if (modalOverlay && !target?.closest('[data-instructor-picker-modal]')) {
        ignore = true;
      }

      let curr: HTMLElement | null = target;
      while (curr && curr !== document.body) {
        const tagName = curr.tagName ? curr.tagName.toLowerCase() : '';
        if (['input', 'textarea', 'select'].includes(tagName)) {
          ignore = true;
          break;
        }
        if (curr.getAttribute && curr.getAttribute('data-no-swipe') === 'true') {
          ignore = true;
          break;
        }
        if (
          !curr.hasAttribute('data-student-tab-bar') &&
          curr.scrollWidth > curr.clientWidth + 20
        ) {
          const style = window.getComputedStyle(curr);
          if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
            ignore = true;
            break;
          }
        }
        curr = curr.parentElement;
      }

      touchStart = {
        x: touch.clientX,
        y: touch.clientY,
        time: Date.now(),
        ignore,
      };
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!touchStart || touchStart.ignore) {
        touchStart = null;
        return;
      }

      const touch = e.changedTouches[0];
      if (!touch) {
        touchStart = null;
        return;
      }

      const deltaX = touch.clientX - touchStart.x;
      const deltaY = touch.clientY - touchStart.y;
      const duration = Date.now() - touchStart.time;
      touchStart = null;

      if (duration > 800) return;

      const absX = Math.abs(deltaX);
      const absY = Math.abs(deltaY);

      if (absX >= 35 && absX > absY * 1.1) {
        const { prevTab, nextTab } = getSwipeNeighborSequence(activeTab, instructorPickerOpen);
        const targetTab = deltaX < 0 ? prevTab : deltaX > 0 ? nextTab : null;

        if (targetTab === 'book') {
          setInstructorPickerOpen(true);
        } else if (targetTab) {
          if (instructorPickerOpen) {
            setInstructorPickerOpen(false);
          }
          goToTab(targetTab);
        }
      }
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });

    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchend', onTouchEnd);
    };
  }, [activeTab, instructorPickerOpen, goToTab]);

  const legacyPanelProps = {
    ...panelProps,
    bookings: isolatedLegacyBookings,
    selectedParticipantId: selectedProgressParticipantId,
    onOpenLesson: (booking: Booking) => {
      const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
      if (cabinetBooking) props.onOpenLesson(cabinetBooking);
    },
    onWriteReview: (booking: Booking) => {
      const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
      if (cabinetBooking) props.onWriteReview(cabinetBooking);
    },
  };

  return (
    <div
      className="relative w-full min-w-0"
      {...(import.meta.env.MODE === 'e2e' &&
      import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true'
        ? {
            'data-testid': 'student-cabinet',
            'data-cabinet-participant-id': selectedProgressParticipantId,
            'data-cabinet-state': participantsError
              ? 'error'
              : !participantsLoading &&
                  participants.some(
                    (participant) => participant.participantId === selectedProgressParticipantId
                  )
                ? 'ready'
                : 'loading',
          }
        : {})}
      style={{
        paddingBottom: studentCabinetFooterHeight,
      }}
    >
      {Boolean(participantsError) && (
        <div className="mb-4">
          <ParticipantPicker
            participants={participants}
            selectedParticipantIds={
              selectedProgressParticipantId ? [selectedProgressParticipantId] : []
            }
            onToggleParticipant={selectParticipant}
            loading={participantsLoading}
            error={participantsError}
            onRetry={() => void reloadParticipants()}
            selectionMode="single"
            t={t as (key: string) => string}
          />
        </div>
      )}
      <div
        key={
          activeTab === 'profile_wallet'
            ? 'cabinet-account-wallet'
            : activeTab === 'home' || activeTab === 'calendar'
              ? 'cabinet-account-sessions'
              : progressViewKey
        }
      >
        {activeTab === 'home' && (
          <StudentCabinetHome
            {...ctx}
            contentPending={isCabinetContentPending({
              participants,
              participantsLoading,
              participantsFailed: Boolean(participantsError),
              progressPending,
              selectedParticipantId: selectedProgressParticipantId,
            })}
            readParticipantId={readParticipantId}
            nextSessionItems={props.accountSessionItems ?? props.sessionItems ?? []}
          />
        )}
        {activeTab === 'training' && <StudentTrainingPanel onGoToTab={goToTab} />}
        {activeTab === 'history' && (
          <StudentHistoryPanel
            userProfile={progressProfile}
            bookings={isolatedLegacyBookings}
            courses={props.courses}
            reviews={props.reviews}
            activityLogs={props.activityLogs}
            dismissedReviewIds={props.dismissedReviewIds}
            onOpenLesson={(booking) => {
              const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
              if (cabinetBooking) props.onOpenLesson(cabinetBooking);
            }}
            onWriteReview={(booking) => {
              const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
              if (cabinetBooking) props.onWriteReview(cabinetBooking);
            }}
            onOpenDevelopment={() => goToTab('development')}
            onBack={() => goToTab('settings')}
            onToggleRecommendation={handleToggleFeedbackItem}
          />
        )}
        {activeTab === 'development' && (
          <StudentDevelopmentPanel {...panelProps} onToggleSkillToday={props.onToggleSkillToday} />
        )}
        {activeTab === 'calendar' && (
          <StudentCalendarPanel
            {...panelProps}
            sessionItems={isolatedSessionItems}
            listSessionItems={isolatedSessionItems}
            participantProfiles={ctx.participantProfiles}
            onViewCourseDetails={props.onViewCourseDetails}
            onCourseWithdraw={props.onCourseWithdraw}
            onCourseRequestCancellation={props.onCourseRequestCancellation}
            unreviewedCompletedBookings={props.unreviewedCompletedBookings}
            onDismissReview={props.onDismissReview}
            collaborationProposals={props.collaborationProposals}
            onAcceptProposal={props.onAcceptProposal}
            onDeclineProposal={props.onDeclineProposal}
            proposalSubmittingId={props.proposalSubmittingId}
            onWithdrawCancellation={props.onWithdrawCancellation}
            onRescheduleBooking={props.onRescheduleBooking}
            collaborationSubmittingId={props.collaborationSubmittingId}
          />
        )}
        {activeTab === 'courses' && (
          <StudentCoursesPanel
            {...panelProps}
            courseEnrollments={isolatedEnrollments}
            selectedParticipantId={selectedProgressParticipantId}
            onViewCourseDetails={props.onViewCourseDetails}
            onRequireCourseAuth={props.onRequireCourseAuth}
          />
        )}
        {(activeTab === 'coach' || activeTab === 'instructors') && (
          <StudentCoachPanel
            navigation={coachNavigation}
            onNavigationChange={setCoachNavigation}
            progressLoadState={coachProgress.loadState}
            onRetryProgress={coachProgress.retry}
            bookings={isolatedLegacyBookings}
            courses={props.courses}
            instructors={props.instructors}
            userProfile={progressProfile}
            usersList={props.usersList}
            activityLogs={props.activityLogs}
            skillConfig={props.skillConfig}
            selectedParticipantId={selectedProgressParticipantId}
            onGoToTab={goToTab}
            onChat={(booking) => {
              const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
              if (cabinetBooking) props.onChat(cabinetBooking);
            }}
            onOpenLesson={(booking) => {
              const cabinetBooking = props.bookings.find((item) => item.id === booking.id);
              if (cabinetBooking) props.onOpenLesson(cabinetBooking);
            }}
            onOpenLessonByBookingId={openLessonByBookingId}
            onToggleRecommendation={handleToggleFeedbackItem}
            onBookInstructor={props.onBookInstructor}
            onViewInstructorReviews={props.onViewInstructorReviews}
          />
        )}
        {activeTab === 'settings' && <StudentProfileHubPanel onGoToTab={goToTab} />}
        {activeTab === 'profile_personal' && <StudentProfilePersonalPanel {...legacyPanelProps} />}
        {activeTab === 'profile_participants' && (
          <StudentProfileParticipantsPanel {...legacyPanelProps} />
        )}
        {activeTab === 'profile_wallet' && (
          <StudentProfileWalletPanel {...legacyPanelProps} bookings={legacyBookings} />
        )}
        {activeTab === 'profile_journey' && <StudentProfileJourneyPanel {...legacyPanelProps} />}
        {activeTab === 'profile_skills' && <StudentProfileSkillsPanel {...legacyPanelProps} />}
        {activeTab === 'profile_certificates' && (
          <StudentProfileCertificatesPanel {...legacyPanelProps} />
        )}
        {activeTab === 'profile_achievements' && (
          <StudentProfileAchievementsPanel
            onGoToTab={goToTab}
            reviews={legacyPanelProps.reviews}
            selectedParticipantId={selectedProgressParticipantId}
            skillConfig={props.skillConfig}
            achievementsConfig={props.achievementsConfig}
          />
        )}
        {activeTab === 'profile_season' && <StudentProfileSeasonPanel {...legacyPanelProps} />}
        {activeTab === 'profile_videos' && <StudentProfileVideosPanel {...legacyPanelProps} />}
        {activeTab === 'profile_preferences' && (
          <StudentProfilePreferencesPanel {...legacyPanelProps} />
        )}
      </div>

      <StudentCabinetTabBar
        activeTab={activeTab}
        onSelect={(tab) => {
          setInstructorPickerOpen(false);
          goToTab(tab);
        }}
        onOpenBooking={() => setInstructorPickerOpen(true)}
        instructorPickerOpen={instructorPickerOpen}
      />

      <BookInstructorPickerModal
        open={instructorPickerOpen}
        onClose={() => setInstructorPickerOpen(false)}
        userProfile={props.userProfile}
        bookings={legacyBookings}
        instructors={props.instructors}
        onSelectInstructor={props.onBookInstructor}
        onBrowseCourses={() => goToTab('courses')}
      />
    </div>
  );
};
