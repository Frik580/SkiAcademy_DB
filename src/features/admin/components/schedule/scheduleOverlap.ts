import type { ResolvedResortOperatingHours } from '@ski-academy/shared-domain';
import type { Booking, Course } from '../../../../types';
import { parseCourseDates } from '../../../../app/providers/LanguageContext';
import { formatDateLocalYMD, hourToMinutes, scheduleIntervalsOverlap } from './scheduleUtils';

export const SCHEDULE_TIME_SLOTS = [
  '08:00',
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
] as const;

export const SCHEDULE_CLOSING_TIME_MINUTES = 19 * 60;

export interface ScheduleTimeGrid {
  readonly slots: readonly string[];
  readonly startMinutes: number;
  readonly endMinutes: number;
  readonly configured: boolean;
  readonly canCreate: boolean;
}

export const DEFAULT_SCHEDULE_GRID: ScheduleTimeGrid = {
  slots: SCHEDULE_TIME_SLOTS,
  startMinutes: 8 * 60,
  endMinutes: SCHEDULE_CLOSING_TIME_MINUTES,
  configured: false,
  canCreate: true,
};

function formatSlotTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function resolveScheduleTimeGrid(hours?: ResolvedResortOperatingHours): ScheduleTimeGrid {
  if (hours?.kind === 'invalid') return { ...DEFAULT_SCHEDULE_GRID, canCreate: false };
  if (hours?.kind !== 'configured') return DEFAULT_SCHEDULE_GRID;
  const startMinutes = hourToMinutes(hours.opensAt);
  const endMinutes = hourToMinutes(hours.closesAt);
  const slots: string[] = [];
  for (let minute = startMinutes; minute < endMinutes; minute += 60) {
    slots.push(formatSlotTime(minute));
  }
  return { slots, startMinutes, endMinutes, configured: true, canCreate: true };
}

export function scheduleIntervalWithinGrid(
  grid: ScheduleTimeGrid,
  start: number,
  end: number
): boolean {
  return start >= grid.startMinutes && end <= grid.endMinutes && end > start;
}

export function scheduleCanCreateAt(
  grid: ScheduleTimeGrid,
  time: string,
  durationHours = 1
): boolean {
  const start = hourToMinutes(time);
  return grid.canCreate && scheduleIntervalWithinGrid(grid, start, start + durationHours * 60);
}

/** A sub-hour workday still needs an entry point for a full-working-day block. */
export function scheduleCanOpenSlot(grid: ScheduleTimeGrid, time: string): boolean {
  return (
    scheduleCanCreateAt(grid, time) ||
    (grid.canCreate && grid.endMinutes - grid.startMinutes < 60 && time === grid.slots[0])
  );
}

export function isOutsideConfiguredHours(
  grid: ScheduleTimeGrid,
  start: number,
  end: number
): boolean {
  return grid.configured && !scheduleIntervalWithinGrid(grid, start, end);
}

const SCHEDULE_DURATIONS = [1, 2, 3, 4] as const;

interface ScheduleOverlapOptions {
  bookings: Booking[];
  courses: Course[];
  instructorId: string;
  date: string;
  time: string;
  durationHours: number;
  excludeBookingId?: string;
}

export function hasScheduleOverlap({
  bookings,
  courses,
  instructorId,
  date,
  time,
  durationHours,
  excludeBookingId,
}: ScheduleOverlapOptions): boolean {
  const startMin = hourToMinutes(time);
  const endMin = startMin + durationHours * 60;

  const hasBookingOverlap = bookings.some((booking) => {
    if (booking.instructorId !== instructorId) return false;
    if (booking.date !== date) return false;
    if (booking.status === 'cancelled') return false;
    if (excludeBookingId && booking.id === excludeBookingId) return false;

    const bookingStart = hourToMinutes(booking.time);
    const bookingEnd = bookingStart + booking.durationHours * 60;
    return scheduleIntervalsOverlap(startMin, endMin, bookingStart, bookingEnd);
  });

  if (hasBookingOverlap) return true;

  return courses.some((course) => {
    if (!course.instructorIds?.includes(instructorId)) return false;

    const {
      start: courseStart,
      end: courseEnd,
      startTime,
      endTime,
    } = parseCourseDates(course.dates);
    const courseStartDate = formatDateLocalYMD(courseStart);
    const courseEndDate = formatDateLocalYMD(courseEnd);

    if (date < courseStartDate || date > courseEndDate) return false;

    const courseStartMinutes = hourToMinutes(startTime);
    const courseEndMinutes = hourToMinutes(endTime);
    return scheduleIntervalsOverlap(startMin, endMin, courseStartMinutes, courseEndMinutes);
  });
}

interface AvailableMoveTimesOptions {
  grid?: ScheduleTimeGrid;
  bookings: Booking[];
  courses: Course[];
  instructorId: string;
  date: string;
  durationHours: number;
  excludeBookingId?: string;
}

export function getAvailableMoveTimeSlots({
  bookings,
  courses,
  instructorId,
  date,
  durationHours,
  excludeBookingId,
  grid = DEFAULT_SCHEDULE_GRID,
}: AvailableMoveTimesOptions): string[] {
  return grid.slots.filter((time) => {
    if (!scheduleCanCreateAt(grid, time, durationHours)) return false;

    return !hasScheduleOverlap({
      bookings,
      courses,
      instructorId,
      date,
      time,
      durationHours,
      excludeBookingId,
    });
  });
}

interface AvailableDurationsOptions {
  grid?: ScheduleTimeGrid;
  bookings: Booking[];
  courses: Course[];
  instructorId: string;
  date: string;
  time: string;
  excludeBookingId?: string;
}

export function getAvailableScheduleDurations({
  bookings,
  courses,
  instructorId,
  date,
  time,
  excludeBookingId,
  grid = DEFAULT_SCHEDULE_GRID,
}: AvailableDurationsOptions): number[] {
  return SCHEDULE_DURATIONS.filter((durationHours) => {
    if (!scheduleCanCreateAt(grid, time, durationHours)) return false;

    return !hasScheduleOverlap({
      bookings,
      courses,
      instructorId,
      date,
      time,
      durationHours,
      excludeBookingId,
    });
  });
}
