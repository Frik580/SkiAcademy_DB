import type { LessonBookingOutcomeTotals } from '@ski-academy/shared-domain';
import { isCourseBooking } from '../../../domain/availability';
import type { Booking, BookingStatus } from '../../../types';

/**
 * Admin Operations booking counters.
 *
 * Windows (do not mix):
 * - active: current admin_hot operational snapshot (confirmed | pending_cancellation)
 * - completed / no_show / occupied: lifetime lesson bookings, counted by the server
 *   (`admin_outcome_totals`); the browser never loads the history for them
 *
 * Not today/month/season — those belong to canonical finance overview.
 * Revenue is never derived here.
 */
export interface AdminOperationalOverviewMetrics {
  readonly activeBookings: number;
  readonly completedBookings: number;
  readonly noShowBookings: number;
  readonly occupiedBookings: number;
  readonly instructorsCount: number;
  readonly lessonCount: number;
  readonly courseEnrollmentCount: number;
}

const isSystemBlock = (booking: Pick<Booking, 'userId'>) =>
  Boolean(booking.userId?.startsWith('system_block_'));

function isHotOperationalStatus(status: BookingStatus): boolean {
  return status === 'confirmed' || status === 'pending_cancellation';
}

export function computeAdminOperationalOverview(input: {
  readonly hotMonitorRows: readonly Booking[];
  readonly outcomeTotals: LessonBookingOutcomeTotals;
  readonly instructorsCount: number;
}): AdminOperationalOverviewMetrics {
  let activeBookings = 0;
  let lessonCount = 0;
  let courseEnrollmentCount = 0;

  for (const booking of input.hotMonitorRows) {
    if (isSystemBlock(booking)) continue;
    if (isCourseBooking(booking)) courseEnrollmentCount += 1;
    else lessonCount += 1;
    if (isHotOperationalStatus(booking.status)) {
      activeBookings += 1;
    }
  }

  const { completed, noShow } = input.outcomeTotals;
  return {
    activeBookings,
    completedBookings: completed,
    noShowBookings: noShow,
    occupiedBookings: completed + noShow,
    instructorsCount: input.instructorsCount,
    lessonCount,
    courseEnrollmentCount,
  };
}
