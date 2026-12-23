import React, { useMemo } from 'react';
import { LazyMotion, domAnimation } from 'framer-motion';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../app/providers/LanguageContext';
import { useNotifications } from '../features/notifications';
import { useTheme } from '../hooks/useTheme';
import { useResortStats } from '../hooks/useResortStats';
import { useInstructorFilters } from '../hooks/useInstructorFilters';
import { Navbar } from '../app/components/Navbar';
import { ModalHost } from '../features/shell';
import { AppRoutes } from './routes/AppRoutes';
import { FeaturePageShell } from './FeaturePageShell';
import { logger } from '../shared';

import { useAuthStore } from '../features/auth/session';
import { useProfileStore } from '../features/profile/runtime';
import { useNotificationActions } from '../features/notifications';
import { useUnreadNotificationCount } from '../features/notifications';
import { useBookingsStore } from '../features/bookings';
import { selectLessonBookingItems, useLessonBookingStore } from '../features/lesson-bookings';
import { useUiStore } from '../features/shell';
import {
  applyParticipantProgressToProfile,
  emptyParticipantProgressView,
  useParticipantProgressStore,
} from '../features/participant-progress';

export const AppShell: React.FC = () => {
  const { addNotification } = useNotifications();
  const { t, language } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();

  const userProfile = useProfileStore((s) => s.userProfile);
  const progressById = useParticipantProgressStore((s) => s.byId);
  const self = useParticipantProgressStore((s) => s.self);
  const navbarProfile = useMemo(() => {
    if (!userProfile) return null;
    const selfId = self?.accountId === userProfile.uid ? self.participantId : undefined;
    return applyParticipantProgressToProfile(
      userProfile,
      selfId ? (progressById[selfId] ?? emptyParticipantProgressView(selfId)) : undefined
    );
  }, [userProfile, progressById, self]);
  const dismissedReviewIds = useProfileStore((s) => s.dismissedReviewIds);
  const handleSignOut = useAuthStore((s) => s.handleSignOut);

  const bookings = useLessonBookingStore(selectLessonBookingItems);
  const reviewBookingStates = useBookingsStore((s) => s.reviewBookingStates);

  const unreadNotificationCount = useUnreadNotificationCount();
  const { handleMarkNotificationsAsRead } = useNotificationActions();

  const dbStatusWarning = useUiStore((s) => s.dbStatusWarning);
  const setDbStatusWarning = useUiStore((s) => s.setDbStatusWarning);
  const setIsNotifHistoryOpen = useUiStore((s) => s.setIsNotifHistoryOpen);
  const setIsAuthModalOpen = useUiStore((s) => s.setIsAuthModalOpen);

  const {
    resortConfig,
    isResortConfigReady,
    conditions,
    presentation,
    tempC,
    snowDepthCm,
    newSnow24h,
    windKmh,
    weatherCode,
    openLifts,
    isFahrenheit,
    setIsFahrenheit,
    isResortLoading,
    lastUpdated,
    handleRefreshResortStats,
  } = useResortStats();

  useInstructorFilters(language);

  const isAdminRoute = location.pathname === '/admin';
  const isPaddedWorkspaceRoute = isAdminRoute || location.pathname === '/instructor';
  const isHomeRoute = location.pathname === '/';

  const unreviewedCompletedCount = useMemo(() => {
    if (!userProfile?.uid) return 0;

    const statesByBookingId = new Map<string, (typeof reviewBookingStates)[number]>(
      reviewBookingStates.map((state) => [state.bookingId as string, state])
    );
    return bookings.filter((booking) => {
      const reviewState = statesByBookingId.get(booking.id);
      if (reviewState?.eligible !== true || reviewState.reviewed) return false;
      if (dismissedReviewIds.includes(booking.id)) return false;
      return true;
    }).length;
  }, [bookings, reviewBookingStates, userProfile?.uid, dismissedReviewIds]);

  const notificationBadgeCount = unreadNotificationCount + unreviewedCompletedCount;

  const handleOpenNotifications = () => {
    setIsNotifHistoryOpen(true);
    void handleMarkNotificationsAsRead();
  };

  const onSignOut = async () => {
    try {
      await handleSignOut();
      navigate('/', { replace: true });
      addNotification('info', t('loggedOut'), t('loggedOutDesc'));
    } catch (err) {
      logger.error(err);
    }
  };

  return (
    <LazyMotion features={domAnimation}>
      <div className="min-h-screen flex flex-col bg-[var(--bg)] text-[var(--ink)] transition-colors duration-300">
        <Navbar
          userProfile={navbarProfile}
          onOpenNotifications={handleOpenNotifications}
          unreadNotificationCount={notificationBadgeCount}
          onSignOut={onSignOut}
          theme={theme}
          onToggleTheme={toggleTheme}
          onSignInClick={() => setIsAuthModalOpen(true)}
        />

        <FeaturePageShell
          isPaddedWorkspace={isPaddedWorkspaceRoute}
          isHomeRoute={isHomeRoute}
          isAuthenticated={Boolean(userProfile)}
          dbStatusWarning={dbStatusWarning}
          onDismissDbWarning={() => setDbStatusWarning(null)}
        >
          <AppRoutes
            resortData={{
              resortConfig,
              isResortConfigReady,
              conditions,
              presentation,
              tempC,
              snowDepthCm,
              newSnow24h,
              windKmh,
              weatherCode,
              openLifts,
              isFahrenheit,
              isResortLoading,
              lastUpdated,
            }}
            setIsFahrenheit={setIsFahrenheit}
            onRefreshResortStats={handleRefreshResortStats}
            onSignOut={onSignOut}
          />
        </FeaturePageShell>

        <ModalHost />
      </div>
    </LazyMotion>
  );
};
