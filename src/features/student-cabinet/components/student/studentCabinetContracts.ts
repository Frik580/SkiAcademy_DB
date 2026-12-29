import type {
  ActivityLog,
  Booking,
  Course,
  Instructor,
  Review,
  UserProfile,
} from '../../../../types';
import type { AchievementsConfig, SkillConfig } from '../../../../domain/achievements';
import type { TodayTaskRef } from '../..';
import type {
  NextSessionItem,
  StudentCabinetTab,
  TodaySessionCountdown,
  TodayTask,
} from './studentCabinetUtils';
import type { CabinetSessionItem, MiniCalendarDay } from '../../../../features/course-enrollments';
import type { CanonicalRecommendationTodayTask } from '../../studentLessonFeedbackPresentation';
import type { ParticipantProgressView } from '../../../participant-progress/applyParticipantProgressToProfile';
import type { DashboardTileSize } from '../../../settings/studentDashboardLayout';

export interface ParticipantTodayProgressInput {
  readonly level?: number;
  readonly todayXP: number | null;
  readonly todayLevelUp: number | null;
  readonly exercises: readonly {
    itemId: string;
    title: string;
    delta: number;
    newScore: number;
    maxPoints: number;
  }[];
}

export type StudentBooking =
  import('../../../../features/lesson-bookings/lessonBookingContracts').LessonBookingCabinetItem;
export type StudentCourse = Course;
export type StudentInstructor = Instructor;
export type StudentProfile = UserProfile;
export type StudentReview = Review;
export type StudentActivityLog = ActivityLog;
export type StudentSkillConfig = SkillConfig;

export interface SessionCountdownBlockInput {
  onExpire?: () => void;
  dashboardSize?: DashboardTileSize;
  countdown: TodaySessionCountdown;
  countdowns?: readonly TodaySessionCountdown[];
  participants?: readonly SessionParticipantInput[];
  participantsBySessionKey?: Readonly<Record<string, readonly SessionParticipantInput[]>>;
  courses: StudentCourse[];
  instructors: StudentInstructor[];
  usersList: StudentProfile[];
}

export interface CurrentSessionsBlockInput {
  sessions: CabinetSessionItem[];
  participantsBySessionKey?: Readonly<Record<string, readonly SessionParticipantInput[]>>;
  courses: StudentCourse[];
  instructors: StudentInstructor[];
  usersList: StudentProfile[];
  onOpenLesson: (booking: Booking) => void;
  onOpenSession: (booking: Booking) => void;
  onViewCourseDetails?: (courseId: string, enrollmentId?: string) => void;
  hasUnreadChat?: (bookingId: string) => boolean;
}

export interface SessionParticipantInput {
  readonly participantId: string;
  readonly displayName: string;
  readonly avatarUrl?: string;
}

export interface NextSessionBlockInput {
  readState?: {
    readonly initialLoading: boolean;
    readonly error: boolean;
    readonly onRetry: () => void;
  };
  participantsBySessionKey?: Readonly<Record<string, readonly SessionParticipantInput[]>>;
  nextSessions: NextSessionItem[];
  miniDays: MiniCalendarDay[];
  courses: StudentCourse[];
  instructors: StudentInstructor[];
  usersList: StudentProfile[];
  onGoToTab: (tab: StudentCabinetTab) => void;
  onOpenLesson: (booking: Booking) => void;
  onOpenSession: (booking: Booking) => void;
  onViewCourseDetails?: (courseId: string, enrollmentId?: string) => void;
  hasUnreadChat?: (bookingId: string) => boolean;
}

export interface TodayProgressBlockInput {
  dashboardSize?: DashboardTileSize;
  scopeParticipant?: SessionParticipantInput;
  progress: ParticipantTodayProgressInput;
  selectedParticipantId?: string;
  achievementsConfig?: AchievementsConfig;
  skillConfig?: StudentSkillConfig;
}

export interface SkillRadarChartInput {
  userProfile: Pick<
    StudentProfile,
    'level' | 'skillScores' | 'skillComments' | 'todaySkillItemIds'
  >;
  skillConfig?: StudentSkillConfig;
  onToggleSkillToday?: (skillItemId: string, pinned: boolean) => void;
  onPinSkillsToday?: (skillItemIds: string[]) => void | Promise<void>;
  compact?: boolean;
  embed?: boolean;
  className?: string;
}

export type StudentTrainingPanelInput = Pick<StudentCabinetHomeContext, 'onGoToTab'>;

export type StudentDevelopmentPanelInput = Pick<
  StudentCabinetHomeContext,
  'userProfile' | 'skillConfig' | 'activityLogs' | 'onPinSkillsToday' | 'onGoToTab'
> & {
  onToggleSkillToday?: (skillItemId: string, pinned: boolean) => void;
};

export type StudentProfileHubInput = Pick<StudentCabinetHomeContext, 'onGoToTab'>;

export type StudentProfilePanelInput = Pick<
  StudentCabinetHomeContext,
  | 'userProfile'
  | 'bookings'
  | 'courses'
  | 'reviews'
  | 'activityLogs'
  | 'dismissedReviewIds'
  | 'skillConfig'
  | 'achievementsConfig'
  | 'onGoToTab'
  | 'onOpenLesson'
  | 'onWriteReview'
  | 'onContinueDevelopment'
  | 'onToggleRecommendation'
  | 'onToggleSkillToday'
  | 'onPinSkillsToday'
> & {
  onUpdateProfile?: (data: Partial<StudentProfile>) => Promise<void>;
  selectedParticipantId?: string;
};

export type StudentProfileAchievementsInput = Pick<
  StudentProfilePanelInput,
  'onGoToTab' | 'reviews' | 'selectedParticipantId' | 'skillConfig' | 'achievementsConfig'
>;

export type StudentCabinetPanelInput = {
  userProfile: StudentProfile;
  bookings: readonly StudentBooking[];
  courses: StudentCourse[];
  instructors: StudentInstructor[];
  usersList?: StudentProfile[];
  onOpenLesson: (booking: StudentBooking) => void;
  onGoToTab: (tab: StudentCabinetTab) => void;
  onToggleSkillToday?: (skillItemId: string, pinned: boolean) => void;
  onToggleTodayTaskComplete?: (taskId: string, done: boolean) => void;
  onAddCustomTodayTask?: (text: string) => void;
  onCancel: (booking: StudentBooking) => void;
  onChat: (booking: StudentBooking) => void;
  hasUnreadChat?: (bookingId: string) => boolean;
  onWriteReview: (booking: StudentBooking) => void;
  onSignOut: () => void;
  onUpdateProfile?: (data: Partial<StudentProfile>) => Promise<void>;
  onLevelBadgeClick: (level?: number) => void;
  skillProgress: ReturnType<
    typeof import('../../../../domain/achievements').calculateSkillProgress
  >;
};

export type StudentProfilePanelProps = StudentProfilePanelInput & {
  onSignOut: () => void;
  onInvalidFile: () => void;
  onUploadSuccess: () => void;
  onUploadError: () => void;
  skillProgress: ReturnType<
    typeof import('../../../../domain/achievements').calculateSkillProgress
  >;
  walletLedgerEntries?: import('../../../../types').WalletLedgerEntry[];
};

/** The complete data boundary for the student-cabinet home container. */
export interface StudentCabinetHomeContext {
  /** The selected Participant or their progress is still on the way. */
  contentPending?: boolean;
  /** Whose data may be read ahead while the content is pending; never shown as the selection. */
  readParticipantId?: string;
  participantProgress?: ParticipantProgressView;
  participantProfiles?: readonly SessionParticipantInput[];
  /** Account sessions before header filtering for next, countdown, and current blocks. */
  nextSessionItems?: readonly CabinetSessionItem[];
  /** Account-level today fact, independent of header participant selection. */
  hasAnyParticipantSessionToday: boolean;
  userProfile: UserProfile;
  selectedParticipantId?: string;
  bookings: Booking[];
  /** Account-authorized bookings used only for account-level review prompts. */
  reviewBookings?: Booking[];
  sessionItems: readonly CabinetSessionItem[];
  courses: Course[];
  instructors: Instructor[];
  usersList?: UserProfile[];
  reviews: Review[];
  activityLogs?: ActivityLog[];
  dismissedReviewIds?: string[];
  skillConfig?: SkillConfig;
  achievementsConfig?: AchievementsConfig;
  onOpenSession: (booking: Booking) => void;
  onOpenLesson: (booking: Booking) => void;
  onOpenLessonByBookingId?: (lessonBookingId: string) => void;
  onWriteReview: (booking: Booking) => void;
  onDismissReview?: (bookingId: string) => void;
  onGoToTab: (tab: StudentCabinetTab) => void;
  onOpenDevelopmentSection: (sectionId: string) => void;
  onContinueDevelopment: () => void;
  onToggleRecommendation?: (bookingId: string, recommendationId: string, checked: boolean) => void;
  onToggleSkillToday?: (skillItemId: string, pinned: boolean) => void;
  onPinSkillsToday?: (skillItemIds: string[]) => void | Promise<void>;
  onToggleTodayTaskComplete?: (taskId: string, done: boolean) => void;
  onAddCustomTodayTask?: (text: string) => void;
  onRemoveTodayTask?: (task: TodayTaskRef) => void;
  onViewCourseDetails: (course: Course, enrollmentId?: string) => void;
  onRequireCourseAuth: (course: Course) => void;
  onBookInstructor: (instructor: Instructor) => void;
  onViewInstructorReviews: (instructor: Instructor) => void;
  hasUnreadChat?: (bookingId: string) => boolean;
  resortSnapshot?: import('./StudentHomeBottomSections').StudentCabinetResortSnapshot;
  onToggleTemperatureUnit?: () => void;
}

/** Input boundary for the presentational "today" section. */
export interface StudentTodaySectionInput {
  schoolTimeZone?: string;
  todayProgress?: ParticipantTodayProgressInput;
  scopeParticipant?: SessionParticipantInput;
  countdown?: TodaySessionCountdown | null;
  countdownParticipants?: readonly SessionParticipantInput[];
  participantsBySessionKey?: NextSessionBlockInput['participantsBySessionKey'];
  currentSessions: CabinetSessionItem[];
  currentParticipantsBySessionKey?: CurrentSessionsBlockInput['participantsBySessionKey'];
  nextSession?: CabinetSessionItem | null;
  nextSessions?: NextSessionItem[];
  sessionItems: readonly CabinetSessionItem[];
  miniDays: MiniCalendarDay[];
  courses: Course[];
  instructors?: Instructor[];
  usersList?: UserProfile[];
  todayTasks: TodayTask[];
  bookings: Booking[];
  reviews?: Review[];
  userProfile?: UserProfile;
  selectedParticipantId?: string;
  achievementsConfig?: AchievementsConfig;
  skillConfig?: SkillConfig;
  onOpenSession: (booking: Booking) => void;
  onOpenLesson: (booking: Booking) => void;
  onViewCourseDetails?: (courseId: string, enrollmentId?: string) => void;
  onGoToTab: (tab: StudentCabinetTab) => void;
  onContinueDevelopment: () => void;
  pendingRecommendation?: CanonicalRecommendationTodayTask;
  onToggleRecommendation?: (bookingId: string, recommendationId: string, checked: boolean) => void;
  onToggleSkillToday?: (skillItemId: string, pinned: boolean) => void;
  onToggleTodayTaskComplete?: (taskId: string, done: boolean) => void;
  onAddCustomTodayTask?: (text: string) => void;
  onRemoveTodayTask?: (task: TodayTaskRef) => void;
  hasUnreadChat?: (bookingId: string) => boolean;
}
