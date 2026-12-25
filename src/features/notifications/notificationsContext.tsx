import React, { createContext, useContext, useState, useCallback } from 'react';
import { X, CheckCircle, AlertTriangle, Info, ShieldAlert } from 'lucide-react';

export interface Notification {
  id: string;
  type: 'success' | 'warning' | 'info' | 'error';
  title: string;
  message: string;
  timestamp: Date;
}

interface NotificationContextType {
  notifications: Notification[];
  addNotification: (type: Notification['type'], title: string, message: string) => void;
  removeNotification: (id: string) => void;
  clearAll: () => void;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

export const useNotifications = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return context;
};

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [notifications, setNotifications] = useState<Notification[]>([]);

  const addNotification = useCallback(
    (type: Notification['type'], title: string, message: string) => {
      const id = Math.random().toString(36).substring(2, 9);
      const newNotif: Notification = {
        id,
        type,
        title,
        message,
        timestamp: new Date(),
      };

      setNotifications((prev) => [newNotif, ...prev].slice(0, 10)); // keep last 10 notifications

      // Auto remove after 6 seconds
      setTimeout(() => {
        setNotifications((prev) => prev.filter((n) => n.id !== id));
      }, 6000);
    },
    []
  );

  const removeNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    setNotifications([]);
  }, []);

  return (
    <NotificationContext.Provider
      value={{ notifications, addNotification, removeNotification, clearAll }}
    >
      {children}
      {/* Toast Notification Area */}
      <div className="fixed bottom-4 sm:bottom-6 left-4 sm:left-auto right-4 sm:right-6 z-50 flex flex-col gap-3 max-w-[calc(100vw-2rem)] sm:max-w-sm w-auto sm:w-full">
        {notifications.slice(0, 4).map((n) => (
          <div
            key={n.id}
            id={`toast-${n.id}`}
            className="flex items-start gap-3 p-4 border bg-[var(--bg)] shadow-xl transition-all duration-300 animate-slide-in rounded-none hover:scale-[1.01]"
            style={{
              borderColor:
                n.type === 'success'
                  ? '#10b981'
                  : n.type === 'warning'
                    ? '#f59e0b'
                    : n.type === 'error'
                      ? '#ef4444'
                      : '#3b82f6',
            }}
          >
            <div className="shrink-0 mt-0.5">
              {n.type === 'success' && <CheckCircle className="w-5 h-5 text-emerald-500" />}
              {n.type === 'warning' && <AlertTriangle className="w-5 h-5 text-amber-500" />}
              {n.type === 'error' && <ShieldAlert className="w-5 h-5 text-red-500" />}
              {n.type === 'info' && <Info className="w-5 h-5 text-blue-500" />}
            </div>

            <div className="flex-1 min-w-0">
              <h4 className="type-card-title text-[var(--ink)]">{n.title}</h4>
              <p className="type-caption text-[var(--ink-dim)] mt-1 whitespace-pre-wrap">
                {n.message}
              </p>
            </div>

            <button
              id={`close-toast-${n.id}`}
              onClick={() => removeNotification(n.id)}
              className="shrink-0 p-1 border border-[var(--border)] bg-black/5 hover:border-[var(--ink)] hover:bg-black/10 text-[var(--ink-dim)] hover:text-[var(--ink)] transition rounded-none cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </NotificationContext.Provider>
  );
};
