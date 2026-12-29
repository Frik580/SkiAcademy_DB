import { useSchoolTimeZone, retrySchoolTimeZone } from '../../../settings/schoolTimeZone';
import {
  useStudentTodayAchievements,
  hasStudentTodayProgress,
} from './useStudentTodayAchievements';
import { StudentDashboardTileHeader, StudentDashboardTileBody } from './StudentDashboardTile';
import React, { useMemo, useRef, useState } from 'react';
import { YourJourneySection } from '../../../../features/journey';
import { getMiniCalendarDaysFromSessions } from '../../../../features/course-enrollments/sessionScheduleHelpers';
import {
  getCurrentSessions,
  getFirstName,
  getGreeting,
  getTodayTasks,
  getNextStepAction,
  getNeedsAttentionBookings,
} from './studentCabinetUtils';
import { buildCanonicalRecommendationTodayTasks } from '../../studentLessonFeedbackPresentation';
import { usePresentedParticipantLessonFeedback } from '../../usePresentedParticipantLessonFeedback';
import { StudentDevelopmentLink } from '../../../../ui/StudentDevelopmentLink';
import { StudentNeedsAttention } from './StudentNeedsAttention';
import {
  CurrentSessionsBlock,
  NextSessionBlock,
  SessionCountdownBlock,
} from './StudentTodaySessionBlocks';
import { TodayTasksBlock } from './StudentTodayTasksBlock';
import { PresentedTodayProgressBlock } from './StudentTodayProgressBlock';
import { StudentNextStepCard } from './StudentNextStepCard';
import { StudentDashboardTile } from './StudentDashboardTile';
import { StudentDashboardColumns } from './StudentDashboardColumns';
import { useCabinetFirstLoading } from '../../useCabinetFirstLoading';
import { CardSkeleton } from '../../../../ui/Skeleton';
import './studentCabinetFoundation.css';
import { useSettingsStore } from '../../../settings/settingsStore';
import { SecondarySettingFeedback } from '../../../settings/SecondarySettingFeedback';
import { StudentAchievementsReadFeedback } from './StudentAchievementsReadFeedback';
import {
  STUDENT_DASHBOARD_TILES,
  type StudentDashboardTileKey,
} from '../../../settings/studentDashboardLayout';
import { LazySkillRadarChart } from './LazySkillRadarChart';
import { StudentCoachSkillCommentsSection } from './StudentCoachSkillCommentsSection';
import { StudentHomeworkDashboardSection } from './StudentHomeworkDashboardSection';
import { useStudentHomeworkSources } from './useStudentHomeworkSources';
import { useAccountLessonHistoryState } from '../../../lesson-bookings/useAccountLessonHistoryState';
import { useAccountParticipantLessonStatsStore } from '../../../lesson-bookings/accountParticipantLessonStatsStore';
import { mapLessonBookingReadModelToCabinetItem } from '../../../lesson-bookings/lessonBookingViewModel';
import { useLessonBookingStore } from '../../../lesson-bookings/lessonBookingStore';
import { reloadAccountHotLessonBookings } from '../../../lesson-bookings/useLessonBookingReadSync';
import { useAccountCourseSessionStore } from '../../../course-enrollments/accountCourseSessionStore';
import { refreshAccountCourseSessions } from '../../../course-enrollments/useAccountCourseSessionSync';
import {
  StudentCabinetWeatherSection,
  StudentCoachRecommendationsSection,
} from './StudentHomeBottomSections';
import { buildNextSessionCards, buildSessionParticipants } from './studentSessionParticipants';
import { getTodaySessionCountdownsFromSessions } from '../../../course-enrollments/sessionScheduleHelpers';
import type { StudentCabinetHomeContext } from './studentCabinetContracts';
import { useStudentCabinetTranslations } from './useStudentCabinetTranslations';
import { ParticipantScopeIndicator } from './ParticipantScopeIndicator';
import { buildParticipantTodayProgress } from './studentTodayProgress';
import { useCabinetSessionNow } from './useCabinetSessionNow';
import { useParticipantProgressDay } from './useParticipantProgressDay';
import { DEFAULT_SKILL_CONFIG, getSkillItemSection } from '../../../../domain/achievements';

type StudentCabinetHomeProps = StudentCabinetHomeContext;

export type { StudentCabinetHomeContext as StudentCabinetContext } from './studentCabinetContracts';

export const StudentCabinetHome: React.FC<StudentCabinetHomeProps> = (props) => {
  const { t, lang } = useStudentCabinetTranslations();
  const [expiredCountdown, setExpiredCountdown] = useState<number | null>(null);
  const layout = useSettingsStore((state) => state.studentDashboardLayout);
  const lessonsLoaded = useLessonBookingStore((state) => state.loaded);
  const lessonsError = useLessonBookingStore((state) => Boolean(state.error));
  const coursesLoaded = useAccountCourseSessionStore((state) => state.loaded);
  const coursesError = useAccountCourseSessionStore((state) => Boolean(state.error));
  const {
    userProfile,
    selectedParticipantId,
    bookings,
    reviewBookings = bookings,
    sessionItems,
    courses,
    instructors,
    reviews,
    usersList = [],
    dismissedReviewIds = [],
    skillConfig,
    onOpenSession,
    onOpenLesson,
    onOpenLessonByBookingId,
    onViewCourseDetails,
    onWriteReview,
    onDismissReview,
    onGoToTab,
    onContinueDevelopment,
    onToggleSkillToday,
    onToggleRecommendation,
    onToggleTodayTaskComplete,
    onAddCustomTodayTask,
    onRemoveTodayTask,
    resortSnapshot,
    onToggleTemperatureUnit,
  } = props;

  const hideProgress = Boolean(userProfile.hideProgressTracking);
  const selectedParticipant = props.participantProfiles?.find(
    (participant) => participant.participantId === selectedParticipantId
  );
  const scopeParticipant =
    (props.participantProfiles?.length ?? 0) > 1 ? selectedParticipant : undefined;
  const recommendationsParticipantId =
    selectedParticipant || !props.participantProfiles ? selectedParticipantId : undefined;
  const feedback = usePresentedParticipantLessonFeedback(bookings);
  const instructorNames = useMemo(
    () => new Map(instructors.map(({ id, name }) => [id, name])),
    [instructors]
  );
  const progressDay = useParticipantProgressDay();
  const todayProgress = buildParticipantTodayProgress(
    selectedParticipantId,
    props.participantProgress,
    skillConfig,
    lang,
    undefined,
    progressDay
  );
  const todayAchievements = useStudentTodayAchievements(
    {
      selectedParticipantId,
      achievementsConfig: props.achievementsConfig,
      skillConfig,
    },
    progressDay
  );
  const pendingFeedback = feedback.incomplete
    .map((item) => feedback.feedbackForLesson(item.lessonBookingId))
    .filter((item): item is NonNullable<typeof item> => item != null);
  const showAchievements = hasStudentTodayProgress(todayProgress, todayAchievements);
  const showAttention =
    pendingFeedback.length > 0 ||
    getNeedsAttentionBookings(reviewBookings, reviews, dismissedReviewIds, userProfile.uid).length >
      0;
  const openLessonById = (lessonBookingId: string) => {
    if (onOpenLessonByBookingId) {
      onOpenLessonByBookingId(lessonBookingId);
      return;
    }
    const booking = bookings.find((item) => item.id === lessonBookingId);
    if (booking) onOpenLesson(booking);
  };

  const nextSessionItems = props.nextSessionItems ?? sessionItems;
  const statsAccountId = useAccountParticipantLessonStatsStore((state) => state.accountId);
  const statsHistoryLoaded = useAccountParticipantLessonStatsStore((state) => state.loaded);
  const statsHistoryItems = useAccountParticipantLessonStatsStore((state) => state.items);
  const historicalHomeworkLessons = useMemo(
    () =>
      statsHistoryLoaded && statsAccountId === userProfile.uid
        ? statsHistoryItems
            .filter((lesson) =>
              lesson.participantIds.some((id) => id === recommendationsParticipantId)
            )
            .map(mapLessonBookingReadModelToCabinetItem)
        : [],
    [
      statsHistoryLoaded,
      statsAccountId,
      statsHistoryItems,
      userProfile.uid,
      recommendationsParticipantId,
    ]
  );
  const homework = useStudentHomeworkSources(
    nextSessionItems,
    recommendationsParticipantId,
    historicalHomeworkLessons,
    userProfile.uid
  );
  const lessonHistory = useAccountLessonHistoryState(userProfile.uid);
  const schoolTimeZone = useSchoolTimeZone();
  // Each of these adds or removes tiles, so they appear together.
  const loading = useCabinetFirstLoading(
    props.contentPending !== undefined &&
      (props.contentPending ||
        !(lessonsLoaded || lessonsError) ||
        !(coursesLoaded || coursesError) ||
        !(schoolTimeZone.ready || schoolTimeZone.error))
  );
  // Behind the placeholder the page is asked for before the Participant is selected.
  const recommendationsReadId =
    recommendationsParticipantId ?? (loading ? props.readParticipantId : undefined);
  const confirmedTimeZone = schoolTimeZone.ready ? schoolTimeZone.timeZone : undefined;
  const sessionNow = useCabinetSessionNow(nextSessionItems, confirmedTimeZone);
  const { nextSessions, participantsBySessionKey } = useMemo(
    () =>
      confirmedTimeZone
        ? buildNextSessionCards(
            nextSessionItems,
            props.participantProfiles ?? [],
            sessionNow,
            confirmedTimeZone
          )
        : { nextSessions: [], participantsBySessionKey: {} },
    [nextSessionItems, props.participantProfiles, sessionNow, confirmedTimeZone]
  );
  const countdowns = useMemo(
    () =>
      confirmedTimeZone
        ? getTodaySessionCountdownsFromSessions(nextSessionItems, sessionNow, confirmedTimeZone)
        : [],
    [nextSessionItems, sessionNow, confirmedTimeZone]
  );
  const countdown = countdowns[0] ?? null;
  const countdownParticipantsBySessionKey = useMemo(
    () =>
      buildSessionParticipants(
        countdowns.map(({ session }) => session),
        props.participantProfiles ?? []
      ),
    [countdowns, props.participantProfiles]
  );
  const currentSessions = useMemo(
    () => getCurrentSessions(nextSessionItems, sessionNow),
    [nextSessionItems, sessionNow]
  );
  const currentParticipantsBySessionKey = useMemo(
    () => buildSessionParticipants(currentSessions, props.participantProfiles ?? []),
    [currentSessions, props.participantProfiles]
  );
  const recommendationTodayTasks = useMemo(
    () =>
      feedback.participantId
        ? buildCanonicalRecommendationTodayTasks({
            items: feedback.items,
            participantId: feedback.participantId,
            dismissedTaskIds: new Set(userProfile.dismissedTodayTaskIds ?? []),
            contextByLessonId: feedback.contextByLessonId,
            language: lang,
          })
        : [],
    [
      feedback.contextByLessonId,
      feedback.items,
      feedback.participantId,
      lang,
      userProfile.dismissedTodayTaskIds,
    ]
  );
  const todayTasks = useMemo(
    () => getTodayTasks(userProfile, lang, skillConfig, recommendationTodayTasks),
    [userProfile, lang, skillConfig, recommendationTodayTasks]
  );
  const miniDays = useMemo(
    () =>
      confirmedTimeZone
        ? getMiniCalendarDaysFromSessions(sessionItems, lang, sessionNow, confirmedTimeZone)
        : [],
    [sessionItems, lang, sessionNow, confirmedTimeZone]
  );
  const showWeather = Boolean(resortSnapshot) && props.hasAnyParticipantSessionToday;

  const viewCourseById = useMemo(
    () =>
      onViewCourseDetails
        ? (courseId: string, enrollmentId?: string) => {
            const course = courses.find((item) => item.id === courseId);
            if (course) onViewCourseDetails(course, enrollmentId);
          }
        : undefined,
    [courses, onViewCourseDetails]
  );

  // The next step is driven only by the participant's skill scores, not coach recommendations.
  const nextStepAction = useMemo(
    () => getNextStepAction(userProfile, undefined, skillConfig, lang),
    [userProfile, skillConfig, lang]
  );
  const nextStepExercise =
    nextStepAction?.kind === 'exercise'
      ? (skillConfig?.items ?? DEFAULT_SKILL_CONFIG.items).find(
          (item) => item.id === nextStepAction.exerciseId
        )
      : undefined;
  const nextStepContext = nextStepExercise
    ? getSkillItemSection(nextStepExercise, lang)
    : undefined;
  const showCountdown = Boolean(
    countdown &&
    countdown.startsAt.getTime() > Date.now() &&
    expiredCountdown !== countdown.startsAt.getTime()
  );
  const tiles: Record<StudentDashboardTileKey, React.ReactNode> = {
    currentSessions:
      currentSessions.length > 0 ? (
        <StudentDashboardTile
          tileKey={STUDENT_DASHBOARD_TILES.currentSessions.key}
          size={STUDENT_DASHBOARD_TILES.currentSessions.defaultSize}
        >
          <CurrentSessionsBlock
            sessions={currentSessions}
            participantsBySessionKey={currentParticipantsBySessionKey}
            courses={courses}
            instructors={instructors}
            usersList={usersList}
            onOpenLesson={onOpenLesson}
            onOpenSession={onOpenSession}
            onViewCourseDetails={viewCourseById}
            hasUnreadChat={props.hasUnreadChat}
          />
        </StudentDashboardTile>
      ) : null,
    countdown:
      countdown && showCountdown ? (
        <SessionCountdownBlock
          key={countdown.startsAt.getTime()}
          dashboardSize={STUDENT_DASHBOARD_TILES.countdown.defaultSize}
          countdown={countdown}
          onExpire={() => setExpiredCountdown(countdown.startsAt.getTime())}
          countdowns={countdowns}
          participantsBySessionKey={countdownParticipantsBySessionKey}
          courses={courses}
          instructors={instructors}
          usersList={usersList}
        />
      ) : null,
    todayTasks: (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.todayTasks.key}
        size={STUDENT_DASHBOARD_TILES.todayTasks.defaultSize}
      >
        <TodayTasksBlock
          key={`tasks:${selectedParticipantId}`}
          todayTasks={todayTasks}
          scopeParticipant={scopeParticipant}
          bookings={bookings}
          onToggleRecommendation={onToggleRecommendation}
          onToggleTodayTaskComplete={onToggleTodayTaskComplete}
          onAddCustomTodayTask={onAddCustomTodayTask}
          onRemoveTodayTask={onRemoveTodayTask}
          onOpenLesson={onOpenLesson}
          onContinueDevelopment={onContinueDevelopment}
        />
      </StudentDashboardTile>
    ),
    nextStep: nextStepAction ? (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.nextStep.key}
        size={STUDENT_DASHBOARD_TILES.nextStep.defaultSize}
      >
        <section className="sc-next-step">
          <StudentDashboardTileHeader
            title={t('scNextStepTitle')}
            actions={
              <ParticipantScopeIndicator
                participant={scopeParticipant}
                visible={Boolean(scopeParticipant)}
              />
            }
          />
          <StudentDashboardTileBody>
            <StudentNextStepCard
              key={`next-step:${selectedParticipantId}`}
              action={nextStepAction}
              contextLabel={nextStepContext}
              onStartExercise={
                onToggleSkillToday
                  ? (exerciseId) => {
                      const pinned = userProfile.todaySkillItemIds?.includes(exerciseId);
                      if (!pinned) return onToggleSkillToday(exerciseId, true);
                    }
                  : undefined
              }
              onOpenRecommendation={openLessonById}
              onContinueDevelopment={onContinueDevelopment}
            />
          </StudentDashboardTileBody>
        </section>
      </StudentDashboardTile>
    ) : null,
    nextSession: confirmedTimeZone ? (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.nextSession.key}
        size={STUDENT_DASHBOARD_TILES.nextSession.defaultSize}
      >
        <NextSessionBlock
          readState={{
            initialLoading: !lessonsLoaded || !coursesLoaded,
            error: lessonsError || coursesError,
            onRetry: () => {
              if (lessonsError) void reloadAccountHotLessonBookings();
              if (coursesError) void refreshAccountCourseSessions().catch(() => undefined);
            },
          }}
          nextSessions={nextSessions}
          participantsBySessionKey={participantsBySessionKey}
          miniDays={miniDays}
          courses={courses}
          instructors={instructors}
          usersList={usersList}
          onGoToTab={onGoToTab}
          onOpenLesson={onOpenLesson}
          onOpenSession={onOpenSession}
          onViewCourseDetails={viewCourseById}
          hasUnreadChat={props.hasUnreadChat}
        />
      </StudentDashboardTile>
    ) : schoolTimeZone.error ? (
      <div role="alert">
        {lang === 'ru'
          ? 'Не удалось загрузить часовой пояс школы.'
          : 'Could not load school time zone.'}
        <button type="button" onClick={retrySchoolTimeZone}>
          {lang === 'ru' ? 'Повторить' : 'Retry'}
        </button>
      </div>
    ) : null,
    todayAchievements: showAchievements ? (
      <PresentedTodayProgressBlock
        key={`progress:${selectedParticipantId}`}
        dashboardSize={STUDENT_DASHBOARD_TILES.todayAchievements.defaultSize}
        progress={todayProgress}
        todayAchievements={todayAchievements}
        scopeParticipant={scopeParticipant}
        selectedParticipantId={selectedParticipantId}
        achievementsConfig={props.achievementsConfig}
        skillConfig={skillConfig}
      />
    ) : null,
    skillRadar: !hideProgress ? (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.skillRadar.key}
        size={STUDENT_DASHBOARD_TILES.skillRadar.defaultSize}
      >
        <section>
          <StudentDashboardTileHeader
            title={t('scSkillRingsTitle')}
            actions={
              <ParticipantScopeIndicator
                participant={scopeParticipant}
                visible={Boolean(scopeParticipant)}
              />
            }
          />
          <StudentDashboardTileBody>
            <LazySkillRadarChart
              key={selectedParticipantId}
              userProfile={userProfile}
              skillConfig={skillConfig}
              onToggleSkillToday={onToggleSkillToday}
              compact
              embed
            />
            <StudentDevelopmentLink
              label={t('studentDevelopmentLink')}
              onNavigate={onContinueDevelopment}
              className="mt-3"
            />
          </StudentDashboardTileBody>
        </section>
      </StudentDashboardTile>
    ) : null,
    needsAttention: showAttention ? (
      <StudentNeedsAttention
        key={`attention:${selectedParticipantId}`}
        dashboardSize={STUDENT_DASHBOARD_TILES.needsAttention.defaultSize}
        bookings={bookings}
        reviewBookings={reviewBookings}
        reviews={reviews}
        userId={userProfile.uid}
        dismissedReviewIds={dismissedReviewIds}
        pendingFeedback={pendingFeedback}
        onOpenLesson={onOpenLesson}
        onOpenFeedbackLesson={openLessonById}
        onWriteReview={onWriteReview}
        onDismissReview={onDismissReview}
      />
    ) : null,
    instructorRecommendations: (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.instructorRecommendations.key}
        size={STUDENT_DASHBOARD_TILES.instructorRecommendations.defaultSize}
      >
        <StudentCoachRecommendationsSection
          key={JSON.stringify([userProfile.uid, recommendationsReadId])}
          participantId={recommendationsReadId}
          scopeParticipant={scopeParticipant}
          instructorNames={instructorNames}
          lessonContext={feedback.contextByLessonId}
          onOpenLesson={openLessonById}
        />
      </StudentDashboardTile>
    ),
    coachSkillComments: (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.coachSkillComments.key}
        size={STUDENT_DASHBOARD_TILES.coachSkillComments.defaultSize}
      >
        <StudentCoachSkillCommentsSection
          key={JSON.stringify([userProfile.uid, recommendationsParticipantId])}
          participantId={recommendationsParticipantId}
          progress={props.participantProgress}
          scopeParticipant={scopeParticipant}
          skillConfig={skillConfig}
          instructors={instructors}
        />
      </StudentDashboardTile>
    ),
    homework: (
      <StudentDashboardTile
        tileKey={STUDENT_DASHBOARD_TILES.homework.key}
        size={STUDENT_DASHBOARD_TILES.homework.defaultSize}
      >
        <StudentHomeworkDashboardSection
          key={JSON.stringify([userProfile.uid, recommendationsParticipantId])}
          accountId={userProfile.uid}
          participantId={recommendationsParticipantId}
          scopeParticipant={scopeParticipant}
          sources={homework.sources}
          sourceFeedback={homework.feedback}
          lessonHistory={lessonHistory}
        />
      </StudentDashboardTile>
    ),
    weather:
      showWeather && resortSnapshot ? (
        <StudentDashboardTile
          tileKey={STUDENT_DASHBOARD_TILES.weather.key}
          size={STUDENT_DASHBOARD_TILES.weather.defaultSize}
        >
          <StudentCabinetWeatherSection
            resort={resortSnapshot}
            onToggleTemperatureUnit={onToggleTemperatureUnit}
          />
        </StudentDashboardTile>
      ) : null,
  };

  const journey = (
    <YourJourneySection
      key={selectedParticipantId}
      appearance="cabinet"
      skillConfig={skillConfig}
      userProfile={userProfile}
      markerParticipant={selectedParticipant}
      animateSequence={false}
      fillViewport
      onOpenDevelopment={onContinueDevelopment}
    />
  );
  // Its height depends on the Participant, so it changes in the same frame as the tiles appear.
  const shownJourney = useRef(journey);
  if (!loading) shownJourney.current = journey;

  return (
    <div className="sc-cabinet-home space-y-0 pb-24 w-full min-w-0">
      <div className="w-full shrink-0">{shownJourney.current}</div>
      {loading && (
        // Lies over the hidden tiles, so it neither takes nor leaves any room.
        <div className="absolute inset-x-0" role="status" aria-label={t('loading')}>
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
            <CardSkeleton count={3} />
          </div>
        </div>
      )}
      <div
        className={`sc-dashboard max-w-7xl mx-auto w-full px-4 sm:px-6 min-w-0 ${loading ? 'invisible' : ''}`}
      >
        <header className="py-6 space-y-2.5 min-w-0">
          <p className="type-body font-medium text-[var(--ink)] break-words">
            {getGreeting(lang, getFirstName(userProfile.displayName))}
          </p>
          <p className="type-caption font-medium uppercase text-[var(--ink-dim)]">
            {t('scTodaySection')}
          </p>
        </header>
        <SecondarySettingFeedback setting="studentDashboardLayout" t={t} showLoading={false} />
        <StudentAchievementsReadFeedback participantId={selectedParticipantId} />
        <StudentDashboardColumns tiles={tiles} order={layout.order} />
      </div>
    </div>
  );
};
