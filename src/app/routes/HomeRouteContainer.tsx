import React, { useEffect } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Navigate } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { YourJourneySection } from '../../features/journey';
import { GroupCoursesSection } from '../../features/courses';
import { HeroCarousel } from '../../app/components/HeroCarousel';
import { InstructorCard } from '../../features/profile/instructors';
import { LessonFilters } from '../../features/courses';
import { ConditionsStrip } from '../../features/resort-conditions';
import { useLanguage } from '../../app/providers/LanguageContext';
import { useAfterFirstPaint } from '../../hooks/useAfterFirstPaint';
import { useTheme } from '../../hooks/useTheme';
import { getDefaultWorkspacePath } from '../../lib/workspaceRoutes';
import { useInstructorFilters } from '../../hooks/useInstructorFilters';
import { useProfileStore } from '../../features/profile/profileStore';
import { useCoursesStore } from '../../features/courses';
import { useSettingsStore } from '../../features/settings';
import { useUiStore } from '../../features/shell';
import { useAuthStore } from '../../features/auth/authStore';
import { useBookingsStore } from '../../features/bookings/bookingsStore';
import {
  selectAllCourseCatalogOperationalStates,
  selectCourseEnrollmentItems,
  useCourseEnrollmentStore,
} from '../../features/course-enrollments';
import { useManagedParticipants } from '../../features/lesson-bookings';
import { useCabinetProgressParticipantSelectionStore } from '../../features/student-cabinet/cabinetProgressParticipantSelectionStore';
import { traceCourseEnrollmentCtaIdentity } from '../../features/courses/courseEnrollmentCtaTrace';
import { shouldSyncAccountCourseEnrollments } from '../../store/accountCourseEnrollmentSync';
import type { AppRoutesProps } from './routeTypes';

/** Connects the public home screen to catalogue data and UI actions. */
export const HomeRouteContainer: React.FC<AppRoutesProps> = ({ resortData, setIsFahrenheit }) => {
  const { t, language } = useLanguage();
  // Navigation, Hero and conditions fill the first screen. The long part below follows one frame
  // later, so its rendering and layout do not hold back the first paint.
  const showBelowFirstScreen = useAfterFirstPaint();
  const { theme } = useTheme();
  const authLoading = useAuthStore((state) => state.authLoading);
  const profileLoading = useProfileStore((state) => state.profileLoading);
  const profileLoadError = useProfileStore((state) => state.profileLoadError);
  const userProfile = useProfileStore((state) => state.userProfile);
  const firebaseUser = useAuthStore((state) => state.firebaseUser);
  const courses = useCoursesStore((state) => state.courses);
  const catalogueScope = useCoursesStore((state) => state.catalogueScope);
  const instructorStatus = useBookingsStore((state) => state.instructorCatalogueStatus);
  const retryInstructors = useBookingsStore((state) => state.retryInstructorCatalogue);
  const courseEnrollments = useCourseEnrollmentStore(selectCourseEnrollmentItems);
  const catalogByCourseId = useCourseEnrollmentStore(selectAllCourseCatalogOperationalStates);
  const { participants } = useManagedParticipants(userProfile?.uid);

  const selectedParticipantId = useCabinetProgressParticipantSelectionStore(
    (state) => state.selectedParticipantId
  );

  useEffect(() => {
    if (!import.meta.env.DEV || !userProfile) return;

    for (const course of courses) {
      traceCourseEnrollmentCtaIdentity({
        courseId: course.id,
        selectedParticipantId,
        availableParticipantIds: participants.map((participant) => participant.participantId),
        courseEnrollments,
        accountId: userProfile.uid,
        accountRole: userProfile.role,
        instructorId: userProfile.instructorId,
        syncEnabled: shouldSyncAccountCourseEnrollments({
          pathname: window.location.pathname,
          accountId: firebaseUser?.uid,
        }),
        pathname: window.location.pathname,
      });
    }
  }, [
    courseEnrollments,
    courses,
    firebaseUser?.uid,
    participants,
    selectedParticipantId,
    userProfile,
  ]);

  const filtersEnabled = useSettingsStore((state) => state.filtersEnabled);
  const skillConfig = useSettingsStore((state) => state.skillConfig);

  const setSelectedInstructor = useUiStore((state) => state.setSelectedInstructor);
  const setSelectedCourseForAuth = useUiStore((state) => state.setSelectedCourseForAuth);
  const setSelectedCourseForDetails = useUiStore((state) => state.setSelectedCourseForDetails);
  const setReviewsInstructor = useUiStore((state) => state.setReviewsInstructor);

  const {
    filteredInstructors,
    searchQuery,
    setSearchQuery,
    selectedSpecialty,
    setSelectedSpecialty,
    selectedLanguage,
    setSelectedLanguage,
    sortBy,
    setSortBy,
    resetFilters,
  } = useInstructorFilters(language);

  const handleScrollToSection = (id: string) => {
    const element = document.getElementById(id);
    element?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  };

  if (
    !authLoading &&
    !profileLoading &&
    !profileLoadError &&
    userProfile &&
    userProfile.role !== 'admin'
  ) {
    return <Navigate to={getDefaultWorkspacePath(userProfile)} replace />;
  }

  return (
    <>
      <HeroCarousel
        data={{
          slides: resortData.resortConfig.slides,
          configReady: resortData.isResortConfigReady,
          language,
          theme,
          slideIntervalSeconds: resortData.resortConfig.slideIntervalSeconds,
          slidesRandomOrder: resortData.resortConfig.slidesRandomOrder,
          isAuthenticated: Boolean(userProfile),
        }}
        actions={{ onScrollToSection: handleScrollToSection }}
      />

      <div className="conditions-sticky-scope shrink-0">
        <ConditionsStrip
          presentation={resortData.presentation}
          onToggleUnit={() => setIsFahrenheit(!resortData.isFahrenheit)}
        />

        {showBelowFirstScreen && (
          <YourJourneySection skillConfig={skillConfig} userProfile={null} />
        )}
      </div>

      {showBelowFirstScreen ? (
        <div className="flex flex-col">
          <div className="flex flex-col">
            <div
              id="main-content-pane"
              className="p-4 sm:p-8 md:p-10 lg:p-12 space-y-16 flex flex-col justify-start min-w-0 w-full"
            >
              <GroupCoursesSection
                data={{
                  courses: catalogueScope === 'instructor' ? [] : courses,
                  courseEnrollments,
                  catalogByCourseId,
                  userProfile,
                  language,
                  selectedParticipantId,
                }}
                actions={{
                  onViewDetails: setSelectedCourseForDetails,
                  onRequireAuth: setSelectedCourseForAuth,
                }}
              />

              <div id="coaches-grid" className="space-y-10 w-full max-w-[1200px] mx-auto">
                <div>
                  <h3 className="font-serif text-[30px] md:text-[36px] font-medium leading-[1.15] tracking-[-0.02em] text-[var(--ink)]">
                    {t('meetGuides')}
                  </h3>

                  <p className="ui-section-eyebrow mt-2">{t('meetGuidesSub')}</p>
                </div>

                {filtersEnabled && (
                  <LessonFilters
                    searchQuery={searchQuery}
                    setSearchQuery={setSearchQuery}
                    selectedSpecialty={selectedSpecialty}
                    setSelectedSpecialty={setSelectedSpecialty}
                    selectedLanguage={selectedLanguage}
                    setSelectedLanguage={setSelectedLanguage}
                    sortBy={sortBy}
                    setSortBy={setSortBy}
                  />
                )}

                {instructorStatus === 'loading' ? (
                  <p role="status" className="ui-empty-state py-16">
                    {t('loading')}
                  </p>
                ) : instructorStatus === 'error' ? (
                  <div role="alert" className="ui-empty-state py-16">
                    <p>{t('instructorCatalogueLoadError')}</p>
                    <button
                      type="button"
                      onClick={retryInstructors}
                      className="btn-secondary px-3 py-2"
                    >
                      {t('retry')}
                    </button>
                  </div>
                ) : filteredInstructors.length === 0 ? (
                  <div className="ui-empty-state py-16">
                    <Compass className="w-10 h-10 text-[var(--ink-dim)] mx-auto mb-3" />

                    <p className="type-caption text-[var(--ink-dim)] uppercase">
                      {t('noCoachesMatch')}
                    </p>

                    <button
                      onClick={resetFilters}
                      className="type-button uppercase text-accent text-accent-hover mt-2 hover:underline transition cursor-pointer"
                    >
                      {t('resetFilters')}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col">
                    <AnimatePresence initial={false}>
                      {filteredInstructors.map((instructor) => (
                        <InstructorCard
                          key={instructor.id}
                          instructor={instructor}
                          onBook={setSelectedInstructor}
                          onViewReviews={setReviewsInstructor}
                          hideEmptyReviews
                        />
                      ))}
                    </AnimatePresence>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        // Keeps the scroll bar and what follows the page out of the first screen.
        <div className="min-h-screen" aria-hidden="true" />
      )}
    </>
  );
};
