import { useCallback } from 'react';
import { useNotificationsStore } from './notificationsStore';

const loadNotificationService = () => import('./notificationService');

/** Notification use-cases composed at the feature boundary. */
export function useNotificationActions() {
  const dbNotifications = useNotificationsStore((state) => state.dbNotifications);

  const handleDeleteNotification = useCallback(async (id: string) => {
    const { deleteNotificationService } = await loadNotificationService();
    await deleteNotificationService(id);
  }, []);

  const handleClearNotifications = useCallback(async () => {
    const { clearNotificationsService } = await loadNotificationService();
    await clearNotificationsService(dbNotifications);
  }, [dbNotifications]);

  const handleMarkNotificationsAsRead = useCallback(async () => {
    // A guest has no stored notifications.
    if (dbNotifications.every((notification) => notification.isRead)) return;
    const { markNotificationsAsReadService } = await loadNotificationService();
    await markNotificationsAsReadService(dbNotifications);
  }, [dbNotifications]);

  return {
    handleDeleteNotification,
    handleClearNotifications,
    handleMarkNotificationsAsRead,
  };
}
