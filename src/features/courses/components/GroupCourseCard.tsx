import { ProtectedImage } from '../../media/ProtectedImage';
import { CourseCatalogFeedback } from './CourseCatalogFeedback';
import type { CourseCatalogLoadInput } from '../groupCourseEnrollmentCta';
import React from 'react';
import { Calendar, Clock } from 'lucide-react';
import {
  translateCourse,
  formatCourseCardDuration,
  useLanguage,
  type Language,
} from '../../../app/providers/LanguageContext';
import { Course, UserProfile } from '../../../types';
import { courseLevelBadgeLabel, getCourseLevelCardBadgeClass } from '../../../domain/course';
import { useCurrency } from '../../../app/providers/CurrencyContext';
import { optimizedImageUrl } from '../../../lib/optimizedImageUrl';
import { staticStill } from '../../../lib/staticMedia';
import { useCurrentMedia } from '../../../lib/staticMediaFreshness';
import { StaticPicture } from '../../../ui/StaticPicture';
import type {
  CourseCatalogOperationalState,
  CourseEnrollmentCabinetItem,
} from '../../course-enrollments';
import {
  resolveParticipantScopedCourseEnrollment,
  selectActiveGuestCourseEnrollment,
} from '../../course-enrollments';
import {
  presentStudentCourseProgress,
  selectEnrollmentForCourseParticipant,
  studentCourseProgressCopyFromLanguage,
} from '../../course-enrollments/courseProgressViewModel';
import { StudentCourseProgressSummary } from '../../course-enrollments/StudentCourseProgressSummary';
import { deriveGroupCourseEnrollmentCtaState } from '../groupCourseEnrollmentCta';
import {
  formatCourseCatalogCardDate,
  resolveCourseCatalogDisplaySchedule,
} from '../courseCatalogDisplaySchedule';

const metaChipClass = (enrolled: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 type-caption text-[var(--ink-dim)] ${
    enrolled
      ? 'border-[var(--border)]/50 bg-[var(--profile-bg)]/70'
      : 'border-[var(--border)]/50 bg-[var(--profile-bg)]'
  }`;

export interface GroupCourseCardProps extends CourseCatalogLoadInput {
  rawCourse: Course;
  courseEnrollments: readonly CourseEnrollmentCabinetItem[];
  /** Sole auto-selected participant, or explicit picker selection. Omit for multi without selection. */
  selectedParticipantId?: string;
  catalogOperational?: CourseCatalogOperationalState;
  userProfile: UserProfile | null;
  language: Language;
  onViewDetails: (course: Course, enrollmentId?: string) => void;
  onRequireAuth: (course: Course) => void;
  className?: string;
}

export const GroupCourseCard: React.FC<GroupCourseCardProps> = ({
  rawCourse,
  courseEnrollments,
  selectedParticipantId,
  catalogOperational,
  catalogStatus,
  onRetryCatalog,
  userProfile,
  language,
  onViewDetails,
  onRequireAuth,
  className = '',
}) => {
  const { t } = useLanguage();
  const { formatPrice } = useCurrency();
  const course = translateCourse(rawCourse, language);
  const imageUrl = useCurrentMedia([course.bgImageUrl])(course.bgImageUrl);
  const enrollment =
    selectEnrollmentForCourseParticipant({
      enrollments: courseEnrollments,
      courseId: course.id,
      selectedParticipantId,
    }) ??
    (!userProfile ? selectActiveGuestCourseEnrollment(courseEnrollments, course.id) : undefined);
  const isEnrolled = selectedParticipantId
    ? resolveParticipantScopedCourseEnrollment({
        enrollments: courseEnrollments,
        courseId: course.id,
        selectedParticipantId,
      })
    : Boolean(enrollment);
  const progress =
    enrollment && selectedParticipantId
      ? presentStudentCourseProgress(
          enrollment,
          studentCourseProgressCopyFromLanguage(language === 'ru' ? 'ru' : 'en', t)
        )
      : undefined;
  const cta = deriveGroupCourseEnrollmentCtaState({
    rawCourse,
    catalogOperational,
    catalogStatus,
    isEnrolled,
    enrollmentLifecycleStatus: enrollment?.lifecycleStatus,
    isClientActive: userProfile?.isClientActive,
  });
  const canCheckGuestStatus =
    !userProfile && (cta.label === 'awaitingPayment' || cta.label === 'enrolled');
  const displayPriceMinorUnits = catalogOperational?.priceMinorUnits ?? rawCourse.priceKZT;
  const { datePart } = resolveCourseCatalogDisplaySchedule({
    legacyDates: course.dates,
    language,
    catalogOperational,
  });
  const cardDate = datePart ? formatCourseCatalogCardDate(datePart) : '';
  const cardDuration = formatCourseCardDuration(course.duration);

  return (
    <article
      className={`ui-card flex flex-col relative overflow-hidden bg-[var(--card-bg)] transition-transform duration-300 hover:-translate-y-1 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${className}`}
    >
      <div className="aspect-[4/3] relative overflow-hidden shrink-0 rounded-t-[var(--radius)]">
        {course.badge && (
          <div className="absolute top-3 left-3 z-10">
            {/^(https?:\/\/|\/|data:image\/)/.test(course.badge) ||
            /\.(png|jpg|jpeg|svg|gif|webp)/i.test(course.badge) ? (
              <ProtectedImage
                src={course.badge}
                referrerPolicy="no-referrer"
                alt="badge"
                className="h-7 w-auto object-contain max-w-[80px]"
              />
            ) : (
              <span className="type-caption font-medium text-white bg-black/30 backdrop-blur-sm px-3 py-1 rounded-full normal-case">
                {course.badge}
              </span>
            )}
          </div>
        )}
        <StaticPicture
          still={staticStill(imageUrl, 1024)}
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 523px"
          alt={course.title}
          loading="lazy"
          decoding="async"
          fetchpriority="low"
          className="w-full h-full object-cover"
          fallback={
            <ProtectedImage
              src={optimizedImageUrl(
                imageUrl ||
                  'https://images.unsplash.com/photo-1551698618-1ffdfe1d9772?auto=format&fit=crop&q=80&w=800',
                960
              )}
              referrerPolicy="no-referrer"
              alt={course.title}
              loading="lazy"
              decoding="async"
              fetchpriority="low"
              sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 523px"
              className="w-full h-full object-cover"
            />
          }
        />
      </div>

      <div className="p-5 lg:p-6 flex-1 flex flex-col justify-between">
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <h4 className="type-card-title flex items-start gap-2 min-w-0 flex-1 text-[var(--ink)]">
              <span className="min-w-0">{course.title}</span>
            </h4>
            {rawCourse.level && (
              <span
                className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 type-caption font-medium uppercase ${isEnrolled ? 'opacity-70' : ''} ${getCourseLevelCardBadgeClass(rawCourse.level)}`}
              >
                {courseLevelBadgeLabel[rawCourse.level]}
              </span>
            )}
          </div>

          {(cardDate || cardDuration) && (
            <div className={`flex flex-wrap gap-2 ${isEnrolled ? 'opacity-80' : ''}`}>
              {cardDate && (
                <span className={metaChipClass(isEnrolled)}>
                  <Calendar className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
                  <span>{cardDate}</span>
                </span>
              )}
              {cardDuration && (
                <span className={metaChipClass(isEnrolled)}>
                  <Clock className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
                  <span>{cardDuration}</span>
                </span>
              )}
            </div>
          )}

          <p className="type-caption text-[var(--ink-dim)]">
            {course.shortDescription || course.description}
          </p>
        </div>

        <div className="mt-3 space-y-6 pt-1">
          <div className="flex items-baseline gap-2">
            <p className="type-metric-lg text-[var(--ink)]">
              {displayPriceMinorUnits != null ? formatPrice(displayPriceMinorUnits) : '—'}
            </p>
            <p className="type-caption text-[var(--ink-dim)]">{t('perCourse')}</p>
          </div>

          <div className="grid grid-cols-[minmax(0,7fr)_minmax(0,3fr)] gap-3 w-full">
            <button
              type="button"
              onClick={() => onRequireAuth(rawCourse)}
              disabled={cta.enrollDisabled && !canCheckGuestStatus}
              className={`w-full min-w-0 px-3 py-2 ${
                canCheckGuestStatus
                  ? 'btn-secondary cursor-pointer'
                  : cta.label === 'enrolled' || cta.label === 'awaitingPayment'
                    ? 'btn-secondary cursor-default'
                    : cta.label === 'accessSuspended'
                      ? 'border border-rose-900/40 text-rose-500 cursor-not-allowed bg-rose-950/10 font-bold'
                      : cta.label === 'enroll'
                        ? 'btn-primary cursor-pointer'
                        : 'btn-secondary cursor-not-allowed opacity-60'
              }`}
            >
              {canCheckGuestStatus ? (
                t('guestCheckStatus')
              ) : cta.label === 'enrolled' ? (
                <span className="flex items-center justify-center gap-1">
                  <span className="text-emerald-500 font-medium type-caption">✔</span>{' '}
                  {t('courseEnrolled')}
                </span>
              ) : cta.label === 'awaitingPayment' ? (
                <span className="flex items-center justify-center gap-1">
                  <span className="text-amber-500 font-medium type-caption">✔</span>{' '}
                  {t('courseAwaitingPayment')}
                </span>
              ) : cta.label === 'accessSuspended' ? (
                t('accessSuspended')
              ) : cta.label === 'loading' ? (
                <CourseCatalogFeedback
                  loading
                  error={false}
                  loadingLabel={t('loading')}
                  errorLabel={t('courseCatalogLoadError')}
                  retryLabel={t('retry')}
                />
              ) : cta.label === 'error' ? (
                t('courseCatalogLoadError')
              ) : cta.label === 'soldOut' ? (
                t('courseSoldOut')
              ) : cta.label === 'unavailable' ? (
                t('courseEnrollmentUnavailable')
              ) : (
                t('enroll')
              )}
            </button>
            <button
              type="button"
              onClick={() => onViewDetails(rawCourse, enrollment?.enrollmentId)}
              className="btn-secondary w-full min-w-0 px-3 py-2 bg-transparent hover:!bg-transparent"
            >
              {t('courseDetails')}
            </button>
          </div>
          <CourseCatalogFeedback
            loading={false}
            error={cta.label === 'error'}
            loadingLabel={t('loading')}
            errorLabel={t('courseCatalogLoadError')}
            retryLabel={t('retry')}
            onRetry={onRetryCatalog}
          />
          {progress && (
            <div className="pt-2">
              <StudentCourseProgressSummary {...progress} />
            </div>
          )}
        </div>
      </div>
    </article>
  );
};

export const sortVisibleCourses = (courses: Course[]) =>
  [...courses]
    .filter((c) => !c.isHidden)
    .sort((a, b) => {
      const orderA = a.order !== undefined ? a.order : 999;
      const orderB = b.order !== undefined ? b.order : 999;
      if (orderA !== orderB) return orderA - orderB;
      return a.title.localeCompare(b.title);
    });
