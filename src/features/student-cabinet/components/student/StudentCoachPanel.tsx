import React, { useMemo, useState } from 'react';
import { STUDENT_CABINET_CONTENT_CLASS } from './studentCabinetPresentation';
import { formatSkillScore } from '../../../../lib/i18n/skillScore';
import { ActivityLog, Booking, Course, Instructor, UserProfile } from '../../../../types';
import { SkillConfig } from '../../../../domain/achievements';
import {
  useLanguage,
  translateInstructor,
  type TranslationKey,
} from '../../../../app/providers/LanguageContext';
import { InstructorCard } from '../../../../features/profile';
import { ChatMedia } from '../../../bookings/components/booking_chat/ChatMedia';
import {
  ScDivider,
  ScPageIntro,
  ScPageTitle,
  SC_PAGE_INTRO_CLASS,
  ScSectionTitle,
  ScTextButton,
  ScTintCard,
  StudentPanelBackLink,
} from './StudentCabinetUI';
import { getMyInstructors, StudentCabinetTab } from './studentCabinetUtils';
import {
  formatMessageTimestamp,
  getInstructorHomeworkMessages,
  getInstructorMessageThreadIds,
  getCurrentSkillComments,
  getInstructorVideoMessages,
  getPreferredChatBooking,
  getStudentBookingsWithInstructor,
  resolveInstructorUserId,
  resolveMessageLessonDate,
  resolveMessageCourseTitle,
} from './coachUtils';
import { useInstructorBookingMessages } from './useInstructorBookingMessages';
import { useInstructorHomeworkHistory } from './useInstructorHomeworkHistory';
import { ParticipantLessonFeedbackList } from '../ParticipantLessonFeedbackList';
import { CoachParticipantAccessPanel } from '../../../../features/booking-collaboration';
import { usePresentedParticipantLessonFeedback } from '../../usePresentedParticipantLessonFeedback';
import {
  instructorLessonCountFromEvidence,
  latestAttendedLessonForInstructor,
  useSelectedParticipantLessonStats,
} from '../../useSelectedParticipantLessonStats';
import { canonicalTimestampToLocalParts } from '../../../lesson-bookings/mapCalendarInput';
import type { ParticipantLessonStatsEvidence } from '@ski-academy/shared-domain';
import {
  participantLessonFeedbackItemKey,
  useParticipantLessonFeedbackStore,
} from '../../../participant-lesson-feedback/participantLessonFeedbackStore';
import {
  ChevronRight,
  ClipboardList,
  ExternalLink,
  ListChecks,
  LucideIcon,
  MessageSquare,
  MessageSquareText,
  Video,
} from 'lucide-react';
import { safeChatLink } from '../../../chat/safeChatLink';
import { useAccountLessonHistoryState } from '../../../lesson-bookings/useAccountLessonHistoryState';

type CoachSubView = 'chat' | 'videos' | 'comments' | 'homework' | 'recommendations';
type CoachView = 'list' | CoachSubView;

export interface CoachNavigation {
  view: CoachView;
  selectedInstructorId: string | null;
}

const EMPTY_BOOKING_IDS: string[] = [];

const COACH_HUB_ITEMS: {
  view: CoachSubView;
  labelKey: TranslationKey;
  descKey: TranslationKey;
  icon: LucideIcon;
}[] = [
  {
    view: 'chat',
    labelKey: 'scCoachChat',
    descKey: 'scCoachChatSub',
    icon: MessageSquare,
  },
  {
    view: 'videos',
    labelKey: 'scCoachVideoReviews',
    descKey: 'scCoachVideoReviewsSub',
    icon: Video,
  },
  {
    view: 'comments',
    labelKey: 'scCoachComments',
    descKey: 'scCoachCommentsSub',
    icon: MessageSquareText,
  },
  {
    view: 'homework',
    labelKey: 'scCoachHomework',
    descKey: 'scCoachHomeworkSub',
    icon: ClipboardList,
  },
  {
    view: 'recommendations',
    labelKey: 'scRecommendations',
    descKey: 'scCoachRecommendationsSub',
    icon: ListChecks,
  },
];

interface StudentCoachPanelProps {
  navigation?: CoachNavigation;
  onNavigationChange?: (navigation: CoachNavigation) => void;
  progressLoadState?: 'idle' | 'loading' | 'loaded' | 'error';
  onRetryProgress?: () => void;
  bookings: Booking[];
  courses: Course[];
  instructors: Instructor[];
  userProfile: UserProfile;
  usersList?: UserProfile[];
  activityLogs?: ActivityLog[];
  skillConfig?: SkillConfig;
  selectedParticipantId?: string;
  onGoToTab: (tab: StudentCabinetTab) => void;
  onChat: (booking: Booking) => void;
  onOpenLesson: (booking: Booking) => void;
  onOpenLessonByBookingId?: (lessonBookingId: string) => void;
  onToggleRecommendation?: (bookingId: string, recommendationId: string, checked: boolean) => void;
  onBookInstructor: (instructor: Instructor) => void;
  onViewInstructorReviews?: (instructor: Instructor) => void;
}

export const StudentCoachPanel: React.FC<StudentCoachPanelProps> = ({
  navigation,
  onNavigationChange,
  progressLoadState = 'loaded',
  onRetryProgress,
  bookings,
  courses,
  instructors,
  userProfile,
  usersList = [],
  skillConfig,
  selectedParticipantId,
  onGoToTab,
  onChat,
  onOpenLesson,
  onOpenLessonByBookingId,
  onToggleRecommendation,
  onBookInstructor,
  onViewInstructorReviews,
}) => {
  const { t, language } = useLanguage();
  const lang = language === 'ru' ? 'ru' : 'en';
  const {
    evidence,
    loading: statsLoading,
    loaded: statsLoaded,
    error: statsError,
  } = useSelectedParticipantLessonStats(selectedParticipantId);
  const feedback = usePresentedParticipantLessonFeedback(bookings);
  const pendingKeys = useParticipantLessonFeedbackStore((state) => state.pendingKeys);
  const [localNavigation, setLocalNavigation] = useState<CoachNavigation>({
    view: 'list',
    selectedInstructorId: null,
  });
  const { view, selectedInstructorId } = navigation ?? localNavigation;
  const setNavigation = onNavigationChange ?? setLocalNavigation;

  const myInstructors = useMemo(
    () =>
      getMyInstructors(bookings, instructors, userProfile.uid, courses).map((ins) =>
        translateInstructor(ins, lang)
      ),
    [bookings, instructors, userProfile.uid, courses, lang]
  );

  const myInstructorIds = useMemo(() => new Set(myInstructors.map((i) => i.id)), [myInstructors]);

  const otherInstructors = useMemo(
    () =>
      instructors
        .filter((i) => !myInstructorIds.has(i.id) && i.isAvailable)
        .map((i) => translateInstructor(i, lang))
        .sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.reviewsCount - a.reviewsCount),
    [instructors, myInstructorIds, lang]
  );

  const selectedInstructor = useMemo(() => {
    if (!selectedInstructorId) return null;
    return myInstructors.find((i) => i.id === selectedInstructorId) ?? null;
  }, [myInstructors, selectedInstructorId]);

  const messageThreadIds = useMemo(
    () =>
      selectedInstructor && view !== 'list'
        ? getInstructorMessageThreadIds(bookings, courses, selectedInstructor.id, userProfile.uid)
        : [],
    [bookings, courses, selectedInstructor, userProfile.uid, view]
  );

  const {
    messages,
    loading: messagesLoading,
    error: messagesError,
    retry: retryMessages,
  } = useInstructorBookingMessages(
    view === 'videos' ? messageThreadIds : EMPTY_BOOKING_IDS,
    JSON.stringify([userProfile.uid, selectedParticipantId, selectedInstructorId])
  );

  const instructorBookings = useMemo(
    () =>
      selectedInstructorId && view !== 'list'
        ? getStudentBookingsWithInstructor(bookings, selectedInstructorId, userProfile.uid)
        : [],
    [bookings, selectedInstructorId, userProfile.uid, view]
  );

  const instructorUserId = selectedInstructor
    ? resolveInstructorUserId(selectedInstructor.id, usersList)
    : undefined;

  const openCoachSection = (instructorId: string, section: CoachSubView) => {
    setNavigation({ selectedInstructorId: instructorId, view: section });
  };

  const goBackToList = () => {
    setNavigation({ selectedInstructorId: null, view: 'list' });
  };

  const videoMessages = selectedInstructor
    ? getInstructorVideoMessages(messages, selectedInstructor, instructorUserId)
    : [];
  // Finished lessons bring their chats with them: until then the homework list may be incomplete.
  const lessonHistory = useAccountLessonHistoryState(userProfile.uid);
  const homeworkHistory = useInstructorHomeworkHistory(
    messageThreadIds,
    JSON.stringify([userProfile.uid, selectedParticipantId, selectedInstructorId]),
    view === 'homework' && Boolean(selectedInstructor)
  );
  const homeworkMessages = selectedInstructor
    ? getInstructorHomeworkMessages(
        homeworkHistory.messages,
        selectedInstructor,
        instructorUserId,
        userProfile.uid,
        selectedParticipantId
      )
    : [];
  const skillComments = getCurrentSkillComments(userProfile, skillConfig, lang, instructors);
  const recommendationRows =
    selectedInstructor && feedback.participantId === selectedParticipantId
      ? feedback.instructorFeedback(selectedInstructor.id)
      : [];

  const renderList = () => (
    <>
      <ScPageIntro
        onBack={() => onGoToTab('home')}
        title={t('scNavCoach')}
        subtitle={t('scCoachHubSub')}
      />

      {statsLoading && !statsLoaded && (
        <p role="status" className="type-compact text-[var(--ink-dim)] py-2">
          {t('loading')}
        </p>
      )}
      {statsError && !statsLoading && (
        <p role="alert" className="type-compact text-[var(--ink-dim)] py-2">
          {t('requestFailed')}
        </p>
      )}
      {!statsLoading && myInstructors.length === 0 && otherInstructors.length === 0 ? (
        <p className="type-compact text-[var(--ink-dim)] py-4">{t('scCoachNoInstructors')}</p>
      ) : (
        <div className="space-y-8">
          {myInstructors.length > 0 && (
            <section className="space-y-8">
              <ScSectionTitle>{t('scMyInstructors')}</ScSectionTitle>
              {myInstructors.map((ins) => {
                const lessonCount = instructorLessonCountFromEvidence(evidence, ins.id);
                const lastAttended = latestAttendedLessonForInstructor(evidence, ins.id);
                const lastLesson = lastAttended ? formatEvidenceDayMonth(lastAttended, lang) : null;
                return (
                  <div key={ins.id} className="space-y-4">
                    <CoachParticipantAccessPanel
                      accountId={userProfile.uid}
                      instructorId={ins.id}
                      participantId={selectedParticipantId}
                    >
                      {({ blocked, bookingAllowed, action }) => (
                        <InstructorCard
                          instructor={ins}
                          onBook={onBookInstructor}
                          onViewReviews={onViewInstructorReviews}
                          bookLabel={t('scBookAgain')}
                          blocked={blocked}
                          bookingAllowed={bookingAllowed}
                          actions={action}
                        />
                      )}
                    </CoachParticipantAccessPanel>
                    <CoachExtendedActions
                      lessonCount={lessonCount}
                      lastLesson={lastLesson}
                      onSelect={(section) => openCoachSection(ins.id, section)}
                    />
                  </div>
                );
              })}
            </section>
          )}

          {myInstructors.length > 0 && otherInstructors.length > 0 && <ScDivider />}

          {otherInstructors.length > 0 && (
            <section className="space-y-8">
              <div className="space-y-1">
                <ScSectionTitle>{t('scAvailableInstructors')}</ScSectionTitle>
                <p className="type-compact text-[var(--ink-dim)]">{t('meetGuidesSub')}</p>
              </div>
              {otherInstructors.map((ins) => (
                <InstructorCard
                  key={ins.id}
                  instructor={ins}
                  onBook={onBookInstructor}
                  onViewReviews={onViewInstructorReviews}
                />
              ))}
            </section>
          )}
        </div>
      )}
    </>
  );

  const renderChat = () => {
    if (!selectedInstructor) return null;
    const preferred = getPreferredChatBooking(bookings, selectedInstructor.id, userProfile.uid);

    return (
      <CoachSectionShell
        title={t('scCoachChat')}
        onBack={goBackToList}
        backLabel={selectedInstructor.name}
      >
        {instructorBookings.length === 0 ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('scCoachNoLessons')}</p>
        ) : (
          <div className="space-y-3">
            {preferred && (
              <ScTintCard tint="accent" className="px-4 py-3.5 space-y-2">
                <p className="type-caption text-[var(--ink-dim)]">{t('scCoachOpenLatestChat')}</p>
                <ScTextButton onClick={() => onChat(preferred)}>
                  {t('scCoachOpenChat')}
                </ScTextButton>
              </ScTintCard>
            )}
            <ScSectionTitle>{t('scCoachSelectLessonChat')}</ScSectionTitle>
            <div className="space-y-2">
              {instructorBookings.map((booking) => (
                <button
                  key={booking.id}
                  type="button"
                  onClick={() => onChat(booking)}
                  className="w-full flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] px-4 py-3 text-left hover:bg-[var(--border-subtle)]/35 transition-colors"
                >
                  <span className="type-compact text-[var(--ink)]">
                    {resolveMessageLessonDate(booking.id, bookings, courses, lang)} · {booking.time}
                  </span>
                  <MessageSquare className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
                </button>
              ))}
            </div>
          </div>
        )}
      </CoachSectionShell>
    );
  };

  const renderVideos = () => {
    if (!selectedInstructor) return null;

    return (
      <CoachSectionShell
        title={t('scCoachVideoReviews')}
        onBack={goBackToList}
        backLabel={selectedInstructor.name}
      >
        {messagesLoading ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('loading')}</p>
        ) : videoMessages.length === 0 && !messagesError ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('scCoachNoVideos')}</p>
        ) : (
          <div className="space-y-4">
            {[...videoMessages].reverse().map((msg) => (
              <ScTintCard key={msg.id} tint="purple" className="px-4 py-3.5 space-y-2">
                <p className="type-caption text-[var(--ink-dim)]">
                  {resolveMessageLessonDate(
                    msg.bookingId,
                    bookings,
                    courses,
                    lang,
                    userProfile.uid
                  )}{' '}
                  · {formatMessageTimestamp(msg.timestamp, lang)}
                </p>
                {msg.text?.trim() && <p className="type-compact text-[var(--ink)]">{msg.text}</p>}
                <ChatMedia
                  value={msg.attachmentUrl!}
                  type="video"
                  name={msg.attachmentName || t('chatVideo')}
                  className="w-full rounded-lg max-h-64 bg-black/20"
                />
              </ScTintCard>
            ))}
          </div>
        )}
        {messagesError && (
          <div role="alert" className="space-y-2">
            <p className="type-compact text-[var(--ink-dim)]">{t('requestFailed')}</p>
            <ScTextButton onClick={retryMessages}>{t('retry')}</ScTextButton>
          </div>
        )}
      </CoachSectionShell>
    );
  };

  const renderComments = () => {
    if (!selectedInstructor) return null;

    return (
      <CoachSectionShell
        title={t('scCoachComments')}
        onBack={goBackToList}
        backLabel={selectedInstructor.name}
      >
        {progressLoadState === 'idle' || progressLoadState === 'loading' ? (
          <p role="status" className="type-compact text-[var(--ink-dim)]">
            {t('loading')}
          </p>
        ) : progressLoadState === 'error' ? (
          <div role="alert">
            <p>{t('requestFailed')}</p>
            <ScTextButton onClick={onRetryProgress}>{t('retry')}</ScTextButton>
          </div>
        ) : skillComments.length === 0 ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('scCoachNoComments')}</p>
        ) : (
          <div className="space-y-3">
            <ScSectionTitle>{t('scCoachCurrentSkillComments')}</ScSectionTitle>
            {skillComments.map(
              ({
                skillId,
                title,
                comment,
                hasScore,
                score,
                maxPoints,
                authorName,
                updatedAtLabel,
              }) => {
                const percent =
                  hasScore && Number.isFinite(score) && Number.isFinite(maxPoints) && maxPoints > 0
                    ? Math.min(100, Math.max(0, (score / maxPoints) * 100))
                    : 0;
                return (
                  <div
                    key={skillId}
                    className="sc-tint-card relative overflow-hidden rounded-xl border border-[#FFD60A]/22 bg-[var(--bg)] px-4 py-3.5"
                  >
                    <div
                      aria-hidden="true"
                      data-testid="skill-comment-fill"
                      className="pointer-events-none absolute inset-y-0 left-0 bg-[#FFD60A]/10 transition-[width] duration-500 ease-out motion-reduce:transition-none"
                      style={{ width: `${percent}%` }}
                    />
                    <div className="relative z-10 space-y-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                        <p className="min-w-0 break-words type-caption font-medium uppercase text-[var(--ink-dim)]">
                          {title}
                        </p>
                        <p className="type-caption font-medium text-amber-600 tabular-nums shrink-0">
                          {maxPoints > 0
                            ? formatSkillScore({ hasScore, earned: score, maxPoints }, language)
                            : hasScore
                              ? score
                              : null}
                        </p>
                      </div>
                      <p className="type-caption text-[var(--ink-dim)]">
                        {authorName}
                        {updatedAtLabel ? ` · ${updatedAtLabel}` : ''}
                      </p>
                      <p className="break-words type-compact text-[var(--ink)]">
                        &ldquo;{comment}&rdquo;
                      </p>
                    </div>
                  </div>
                );
              }
            )}
          </div>
        )}
      </CoachSectionShell>
    );
  };

  const renderHomework = () => {
    if (!selectedInstructor) return null;

    return (
      <CoachSectionShell
        title={t('scCoachHomework')}
        onBack={goBackToList}
        backLabel={selectedInstructor.name}
      >
        {(homeworkHistory.loading || lessonHistory.pending) && homeworkMessages.length === 0 ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('loading')}</p>
        ) : homeworkMessages.length === 0 && !homeworkHistory.error && !lessonHistory.error ? (
          <p className="type-compact text-[var(--ink-dim)]">
            {t(homeworkHistory.hasMore ? 'scCoachHomeworkContinue' : 'scCoachNoHomework')}
          </p>
        ) : (
          <div className="space-y-3">
            {homeworkMessages.map((msg) => {
              const lessonDate = resolveMessageLessonDate(
                msg.bookingId,
                bookings,
                courses,
                lang,
                userProfile.uid
              );
              const courseTitle = resolveMessageCourseTitle(
                msg.bookingId,
                bookings,
                courses,
                lang,
                userProfile.uid
              );
              return (
                <ScTintCard
                  key={JSON.stringify([msg.threadId, msg.id])}
                  tint="green"
                  className="px-4 py-3.5 space-y-2"
                >
                  <div className="space-y-0.5">
                    {courseTitle && (
                      <p className="type-compact font-medium text-[var(--ink)]">{courseTitle}</p>
                    )}
                    <p className="type-caption text-[var(--ink-dim)]">
                      {lessonDate && `${lessonDate} · `}
                      {formatMessageTimestamp(msg.timestamp, lang)}
                    </p>
                  </div>
                  {msg.text?.trim() && <p className="type-compact text-[var(--ink)]">{msg.text}</p>}
                  {msg.attachmentType === 'image' && msg.attachmentUrl && (
                    <div
                      className="block overflow-hidden border border-black/10 bg-black/5 max-w-full rounded-none"
                      title={t('chatAttachedPhotoAlt')}
                    >
                      <ChatMedia
                        value={msg.attachmentUrl}
                        type="image"
                        name={msg.attachmentName || t('chatAttachedPhotoAlt')}
                        openImage
                        className="max-h-[220px] w-auto max-w-full object-contain mx-auto hover:scale-[1.02] transition-transform duration-300 cursor-zoom-in"
                      />
                      {(msg.attachmentName || msg.attachmentSize) && (
                        <div className="p-1 px-2 type-caption text-[var(--ink-dim)] bg-black/15 flex items-center justify-between gap-2 border-t border-black/10">
                          <span className="truncate max-w-[150px]">{msg.attachmentName}</span>
                          {msg.attachmentSize && (
                            <span>{(msg.attachmentSize / 1024).toFixed(1)} KB</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {msg.attachmentType === 'video' && msg.attachmentUrl && (
                    <ChatMedia
                      value={msg.attachmentUrl}
                      type="video"
                      name={msg.attachmentName || t('chatVideo')}
                      className="w-full rounded-lg max-h-64 bg-black/20"
                    />
                  )}
                  {msg.attachmentType === 'link' && safeChatLink(msg.attachmentUrl) && (
                    <a
                      href={safeChatLink(msg.attachmentUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 type-button text-[var(--accent)] hover:underline"
                    >
                      {msg.attachmentName || msg.attachmentUrl}
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  )}
                </ScTintCard>
              );
            })}
          </div>
        )}
        {(homeworkHistory.error || lessonHistory.error) && (
          <div role="alert" className="space-y-2">
            <p className="type-compact text-[var(--ink-dim)]">{t('requestFailed')}</p>
            <ScTextButton
              onClick={() => {
                if (homeworkHistory.error) homeworkHistory.loadMore();
                if (lessonHistory.error) lessonHistory.retry();
              }}
            >
              {t('retry')}
            </ScTextButton>
          </div>
        )}
        {!homeworkHistory.error && homeworkHistory.hasMore && (
          <button
            type="button"
            onClick={homeworkHistory.loadMore}
            disabled={homeworkHistory.loading}
            className="type-button text-[var(--accent)] disabled:opacity-50"
          >
            {homeworkHistory.loading ? t('loading') : t('scCoachEarlierHomework')}
          </button>
        )}
      </CoachSectionShell>
    );
  };

  const renderRecommendations = () => {
    if (!selectedInstructor) return null;

    return (
      <CoachSectionShell
        title={t('scRecommendations')}
        onBack={goBackToList}
        backLabel={selectedInstructor.name}
      >
        {feedback.isLoadingPlaceholder ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('loading')}</p>
        ) : recommendationRows.length === 0 ? (
          <p className="type-compact text-[var(--ink-dim)]">{t('scCoachNoRecommendations')}</p>
        ) : (
          <div className="space-y-4">
            {recommendationRows.map((row) => {
              const pendingItemIds = new Set(
                feedback.participantId
                  ? row.items
                      .filter(
                        (item) =>
                          pendingKeys[
                            participantLessonFeedbackItemKey(
                              feedback.participantId!,
                              row.lessonBookingId,
                              item.itemId
                            )
                          ]
                      )
                      .map((item) => item.itemId)
                  : []
              );
              return (
                <ScTintCard
                  key={row.lessonBookingId}
                  tint="amber"
                  className="px-4 py-3.5 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="type-caption text-[var(--ink-dim)]">
                      {[
                        feedback.formatDate(row.lessonDate, lang) || row.lessonDate,
                        row.instructorName,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <ScTextButton
                      onClick={() => {
                        if (onOpenLessonByBookingId) {
                          onOpenLessonByBookingId(row.lessonBookingId);
                          return;
                        }
                        const booking = bookings.find((item) => item.id === row.lessonBookingId);
                        if (booking) onOpenLesson(booking);
                      }}
                    >
                      {t('scMoreDetails')}
                    </ScTextButton>
                  </div>
                  <ParticipantLessonFeedbackList
                    items={row.items}
                    pendingItemIds={pendingItemIds}
                    onToggle={
                      onToggleRecommendation
                        ? (itemId, completed) =>
                            onToggleRecommendation(row.lessonBookingId, itemId, completed)
                        : undefined
                    }
                    compact
                  />
                </ScTintCard>
              );
            })}
          </div>
        )}
      </CoachSectionShell>
    );
  };

  return (
    <div className={`space-y-6 pb-24 pt-6 ${STUDENT_CABINET_CONTENT_CLASS}`}>
      {view !== 'list' && !selectedInstructor && (
        <CoachSectionShell
          title={t(COACH_HUB_ITEMS.find((item) => item.view === view)!.labelKey)}
          onBack={goBackToList}
          backLabel={t('scNavCoach')}
        >
          <p role="status">{t('scCoachNoLessons')}</p>
        </CoachSectionShell>
      )}
      {view === 'list' && renderList()}
      {view === 'chat' && renderChat()}
      {view === 'videos' && renderVideos()}
      {view === 'comments' && renderComments()}
      {view === 'homework' && renderHomework()}
      {view === 'recommendations' && renderRecommendations()}
    </div>
  );
};

const CoachExtendedActions: React.FC<{
  lessonCount: number;
  lastLesson: string | null;
  onSelect: (view: CoachSubView) => void;
}> = ({ lessonCount, lastLesson, onSelect }) => {
  const { t } = useLanguage();

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--border-subtle)]/20">
        <p className="type-caption text-[var(--ink-dim)]">
          {t('scCoachLessonsCount').replace('{n}', String(lessonCount))}
          {lastLesson ? ` · ${t('scCoachLastLesson').replace('{date}', lastLesson)}` : ''}
        </p>
      </div>
      <div className="divide-y divide-[var(--border-subtle)]">
        {COACH_HUB_ITEMS.map(({ view, labelKey, descKey, icon: Icon }) => (
          <button
            key={view}
            type="button"
            onClick={() => onSelect(view)}
            className="w-full flex items-center gap-4 px-4 py-3.5 text-left hover:bg-[var(--border-subtle)]/40 transition-colors"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/22 bg-[var(--accent-muted)]/45 text-[var(--accent)]">
              <Icon className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block type-compact font-medium text-[var(--ink)]">
                {t(labelKey)}
              </span>
              <span className="block type-caption text-[var(--ink-dim)] mt-0.5 truncate">
                {t(descKey)}
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ink-dim)]" aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
};

function formatEvidenceDayMonth(
  evidence: ParticipantLessonStatsEvidence,
  language: 'en' | 'ru'
): string {
  const { date } = canonicalTimestampToLocalParts(
    evidence.startsAt.seconds,
    evidence.startsAt.nanoseconds,
    evidence.timeZone
  );
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-US', {
    day: 'numeric',
    month: 'long',
  });
}

const CoachSectionShell: React.FC<{
  title: string;
  backLabel: string;
  onBack: () => void;
  children: React.ReactNode;
}> = ({ title, backLabel, onBack, children }) => (
  <div className="space-y-6">
    <div className={SC_PAGE_INTRO_CLASS}>
      <StudentPanelBackLink onClick={onBack} label={backLabel} />
      <ScPageTitle>{title}</ScPageTitle>
    </div>
    {children}
  </div>
);
