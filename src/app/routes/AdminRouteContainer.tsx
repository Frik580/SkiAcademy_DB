import React from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { AdminRoute } from '../../features/shell';
import { useLanguage } from '../../app/providers/LanguageContext';
import { useInstructorFilters } from '../../hooks/useInstructorFilters';
import { LazyLoad } from '../../ui/LazyLoad';
import { RouteContentLoading } from '../../ui/RouteContentLoading';
import { useProfileStore } from '../../features/profile/profileStore';
import { useSettingsStore } from '../../features/settings/settingsStore';
import { loadAdminPanel } from '../../features/admin';

const AdminPanel = React.lazy(loadAdminPanel);

/** Connects the admin screen to its feature actions and domain state. */
export const AdminRouteContainer: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { language } = useLanguage();
  const userProfile = useProfileStore((state) => state.userProfile);
  const usersList = useProfileStore((state) => state.usersList);
  const filtersEnabled = useSettingsStore((state) => state.filtersEnabled);
  const notificationRetentionDays = useSettingsStore((state) => state.notificationRetentionDays);
  const skillConfig = useSettingsStore((state) => state.skillConfig);
  const achievementsConfig = useSettingsStore((state) => state.achievementsConfig);
  const { translatedInstructors } = useInstructorFilters(language);
  const handleToggleFilters = useSettingsStore((state) => state.handleToggleFilters);
  const handleSetNotificationRetentionDays = useSettingsStore(
    (state) => state.handleSetNotificationRetentionDays
  );
  const handleUpdateSkillConfig = useSettingsStore((state) => state.handleUpdateSkillConfig);
  const handleUpdateAchievementsConfig = useSettingsStore(
    (state) => state.handleUpdateAchievementsConfig
  );

  // Links of the retired Test Sessions (ADR-0012). Nothing else in them is kept: a TEST
  // account or payment must not open in LIVE finance, so this runs before any admin read.
  if (searchParams.has('testSession')) return <Navigate to="/admin?tab=system" replace />;

  return (
    <AdminRoute userProfile={userProfile}>
      <LazyLoad fallback={<RouteContentLoading />}>
        <AdminPanel
          key={userProfile?.uid}
          instructors={translatedInstructors}
          usersList={usersList}
          currentUserProfile={userProfile!}
          filtersEnabled={filtersEnabled}
          onToggleFilters={handleToggleFilters}
          notificationRetentionDays={notificationRetentionDays}
          onSetNotificationRetentionDays={handleSetNotificationRetentionDays}
          skillConfig={skillConfig}
          onUpdateSkillConfig={handleUpdateSkillConfig}
          achievementsConfig={achievementsConfig}
          onUpdateAchievementsConfig={handleUpdateAchievementsConfig}
        />
      </LazyLoad>
    </AdminRoute>
  );
};
