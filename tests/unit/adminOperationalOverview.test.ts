import { describe, expect, it } from 'vitest';
import { computeAdminOperationalOverview } from '../../src/features/admin/operations/adminOperationalOverview';
import type { Booking } from '../../src/types';
import { readRepoFile } from '../helpers/readRepoFile';

function hotRow(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'booking_hot_1',
    userId: 'account_client_1',
    instructorId: 'ins_1',
    instructorName: 'Anna',
    instructorAvatar: '',
    date: '2026-09-01',
    time: '10:00',
    durationHours: 2,
    totalPrice: 25000,
    status: 'confirmed',
    ...overrides,
  };
}

describe('admin operational lesson metrics — canonical lifecycle', () => {
  it('13–15. shows the server totals and never mixes completed with no_show', () => {
    const metrics = computeAdminOperationalOverview({
      hotMonitorRows: [hotRow()],
      outcomeTotals: { completed: 7, noShow: 2 },
      instructorsCount: 1,
    });
    expect(metrics.activeBookings).toBe(1);
    expect(metrics.completedBookings).toBe(7);
    expect(metrics.noShowBookings).toBe(2);
    expect(metrics.occupiedBookings).toBe(9);
  });

  it('16–18. does not derive the lifetime totals from the loaded rows', () => {
    const metrics = computeAdminOperationalOverview({
      hotMonitorRows: [hotRow({ status: 'completed' }), hotRow({ id: '2', status: 'no_show' })],
      outcomeTotals: { completed: 0, noShow: 0 },
      instructorsCount: 0,
    });
    expect(metrics.activeBookings).toBe(0);
    expect(metrics.completedBookings).toBe(0);
    expect(metrics.noShowBookings).toBe(0);
    const monitor = readRepoFile('src/features/admin/operations/useAdminMonitorReadModels.ts');
    expect(monitor).not.toContain("view: 'history'");
  });

  it('19–20. revenue authority stays on canonical finance, not booking lifecycle', () => {
    const metrics = computeAdminOperationalOverview({
      hotMonitorRows: [hotRow({ totalPrice: 999_999, status: 'completed' })],
      outcomeTotals: { completed: 1, noShow: 0 },
      instructorsCount: 1,
    });
    expect(metrics).not.toHaveProperty('settledPaymentTotalKzt');
    expect(metrics).not.toHaveProperty('settledRevenueKzt');
    expect(JSON.stringify(metrics)).not.toContain('999999');
    expect(
      readRepoFile('src/features/admin/components/finance/useAdminFinanceReadModels.ts')
    ).toContain("scope: 'admin_financial_overview'");
    expect(readRepoFile('src/features/admin/operations/adminOperationalOverview.ts')).not.toContain(
      'monetary_events'
    );
    expect(readRepoFile('src/features/admin/operations/adminOperationalOverview.ts')).not.toContain(
      'totalPrice'
    );
    expect(
      readRepoFile('src/features/admin/operations/AdminOperationalMetricsHost.tsx')
    ).not.toContain('deletedCompletedStats');
    expect(
      readRepoFile('src/features/admin/operations/AdminOperationalMetricsHost.tsx')
    ).not.toContain('school_global_stats');
    expect(readRepoFile('src/features/bookings/sync/useBookingsSync.ts')).not.toContain(
      'school_global_stats'
    );
    expect(readRepoFile('src/features/bookings/bookingsStore.ts')).not.toContain(
      'deletedCompletedStats'
    );
    expect(readRepoFile('src/features/admin/adminSelectors.ts')).not.toContain(
      'deletedCompletedStats'
    );
  });

  it('does not count course enrollments as lesson completed', () => {
    const metrics = computeAdminOperationalOverview({
      hotMonitorRows: [
        hotRow({ id: 'enrollment_1', instructorId: 'course_alpine', status: 'completed' }),
      ],
      outcomeTotals: { completed: 0, noShow: 0 },
      instructorsCount: 0,
    });
    expect(metrics.courseEnrollmentCount).toBe(1);
    expect(metrics.completedBookings).toBe(0);
    expect(metrics.activeBookings).toBe(0);
  });
});
