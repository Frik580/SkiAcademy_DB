import { useMemo } from 'react';
import { useAdminLessonBookingReadModels } from '../lesson-bookings/useAdminLessonBookingReadModels';
import { useAdminLessonOutcomeTotals } from './useAdminLessonOutcomeTotals';
import { useAdminCourseEnrollmentReadModels } from '../course-enrollments/useAdminCourseEnrollmentReadModels';
import {
  mergeAdminBookingMonitorRows,
  unionAdminMonitorCourseEnrollments,
} from './adminBookingMonitorMapping';

export function useAdminMonitorReadModels() {
  const lessonsHot = useAdminLessonBookingReadModels({
    enabled: true,
    view: 'hot',
    drainAll: true,
  });
  const lessonOutcomeTotals = useAdminLessonOutcomeTotals();
  const enrollmentsRoster = useAdminCourseEnrollmentReadModels({ view: 'roster' });
  const enrollmentsPending = useAdminCourseEnrollmentReadModels({ view: 'pending_guest' });

  const activeBookings = useMemo(() => {
    const monitorEnrollments = unionAdminMonitorCourseEnrollments(
      enrollmentsRoster.list.items,
      enrollmentsPending.list.items
    );
    return mergeAdminBookingMonitorRows(lessonsHot.list.items, monitorEnrollments);
  }, [enrollmentsPending.list.items, enrollmentsRoster.list.items, lessonsHot.list.items]);

  return {
    bookings: activeBookings,
    lessonsHot,
    lessonOutcomeTotals,
    enrollmentsRoster,
    enrollmentsPending,
  };
}
