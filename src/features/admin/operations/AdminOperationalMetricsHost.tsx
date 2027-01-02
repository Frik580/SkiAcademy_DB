import { useMemo } from 'react';
import { computeAdminOperationalOverview } from './adminOperationalOverview';
import { useSharedAdminMonitorReadModels } from './AdminMonitorReadModelsContext';
import { AdminOperationalMetrics } from './AdminOperationalMetrics';

interface AdminOperationalMetricsHostProps {
  readonly instructorsCount: number;
}

/**
 * Operations surface owner for active/completed/no-show booking counters.
 * Requires AdminMonitorReadModelsProvider (monitor scopes and server totals).
 */
export function AdminOperationalMetricsHost({
  instructorsCount,
}: AdminOperationalMetricsHostProps) {
  const { bookings, lessonOutcomeTotals } = useSharedAdminMonitorReadModels();
  const metrics = useMemo(
    () =>
      computeAdminOperationalOverview({
        hotMonitorRows: bookings,
        outcomeTotals: lessonOutcomeTotals.totals,
        instructorsCount,
      }),
    [bookings, instructorsCount, lessonOutcomeTotals.totals]
  );

  return (
    <AdminOperationalMetrics
      activeBookings={metrics.activeBookings}
      completedBookings={metrics.completedBookings}
      noShowBookings={metrics.noShowBookings}
      instructorsCount={metrics.instructorsCount}
    />
  );
}
