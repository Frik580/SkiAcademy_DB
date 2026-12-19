import { describe, expect, it } from 'vitest';
import {
  resolveScheduleTimeGrid,
  scheduleCanOpenSlot,
} from '../../src/features/admin/components/schedule/scheduleOverlap';
import {
  getAvailableMoveTimeSlots,
  getAvailableScheduleDurations,
  hasScheduleOverlap,
  SCHEDULE_CLOSING_TIME_MINUTES,
  SCHEDULE_TIME_SLOTS,
} from '../../src/features/admin';
import type { Booking, Course } from '../../src/types';

const INSTRUCTOR_ID = 'instructor-1';
const DATE = '2026-12-15';

const baseBooking = (overrides: Partial<Booking> = {}): Booking => ({
  id: 'booking-1',
  userId: 'user-1',
  instructorId: INSTRUCTOR_ID,
  instructorName: 'Instructor',
  instructorAvatar: '',
  date: DATE,
  time: '09:00',
  durationHours: 2,
  totalPrice: 100,
  status: 'confirmed',
  difficulty: 'beginner',
  ...overrides,
});

const baseCourse = (overrides: Partial<Course> = {}): Course => ({
  id: 'course-1',
  title: 'Group Course',
  duration: '4 hours',
  description: '',
  dates: 'December 15, 2026 - December 20, 2026, 09:00 - 13:00',
  totalSeats: 10,
  availableSeats: 5,
  price: 200,
  bgImageUrl: '',
  instructorIds: [INSTRUCTOR_ID],
  ...overrides,
});

const overlapCheck = (overrides: Partial<Parameters<typeof hasScheduleOverlap>[0]> = {}) =>
  hasScheduleOverlap({
    bookings: [],
    courses: [],
    instructorId: INSTRUCTOR_ID,
    date: DATE,
    time: '10:00',
    durationHours: 2,
    ...overrides,
  });

describe('hasScheduleOverlap', () => {
  it('detects partial overlap with an existing booking', () => {
    expect(
      overlapCheck({
        bookings: [baseBooking({ time: '09:00', durationHours: 2 })],
        time: '10:00',
        durationHours: 2,
      })
    ).toBe(true);
  });

  it('allows adjacent slots that touch at the boundary', () => {
    expect(
      overlapCheck({
        bookings: [baseBooking({ time: '09:00', durationHours: 1 })],
        time: '10:00',
        durationHours: 1,
      })
    ).toBe(false);
  });

  it('ignores bookings for other instructors', () => {
    expect(
      overlapCheck({
        bookings: [baseBooking({ instructorId: 'other-instructor' })],
      })
    ).toBe(false);
  });

  it('ignores bookings on other dates', () => {
    expect(
      overlapCheck({
        bookings: [baseBooking({ date: '2026-12-16' })],
      })
    ).toBe(false);
  });

  it('ignores cancelled bookings', () => {
    expect(
      overlapCheck({
        bookings: [baseBooking({ status: 'cancelled' })],
      })
    ).toBe(false);
  });

  it('can exclude the booking being moved', () => {
    expect(
      overlapCheck({
        bookings: [baseBooking({ id: 'booking-1', time: '10:00', durationHours: 2 })],
        time: '10:00',
        durationHours: 2,
        excludeBookingId: 'booking-1',
      })
    ).toBe(false);
  });

  it('detects overlap with a group course on the same day', () => {
    expect(
      overlapCheck({
        courses: [baseCourse()],
        time: '10:00',
        durationHours: 2,
      })
    ).toBe(true);
  });

  it('ignores courses outside the requested date range', () => {
    expect(
      overlapCheck({
        courses: [baseCourse()],
        date: '2026-12-25',
        time: '10:00',
        durationHours: 2,
      })
    ).toBe(false);
  });

  it('ignores courses that do not include the instructor', () => {
    expect(
      overlapCheck({
        courses: [baseCourse({ instructorIds: ['other-instructor'] })],
        time: '10:00',
        durationHours: 2,
      })
    ).toBe(false);
  });
});

describe('getAvailableMoveTimeSlots', () => {
  it('returns only slots without overlap and before closing time', () => {
    const available = getAvailableMoveTimeSlots({
      bookings: [baseBooking({ time: '09:00', durationHours: 2 })],
      courses: [],
      instructorId: INSTRUCTOR_ID,
      date: DATE,
      durationHours: 2,
    });

    expect(available).not.toContain('08:00');
    expect(available).not.toContain('09:00');
    expect(available).not.toContain('10:00');
    expect(available).toContain('11:00');
    expect(available).toContain('17:00');
    expect(available).not.toContain('18:00');
  });

  it('includes the current slot when excluding the booking being moved', () => {
    const available = getAvailableMoveTimeSlots({
      bookings: [baseBooking({ id: 'booking-1', time: '10:00', durationHours: 2 })],
      courses: [],
      instructorId: INSTRUCTOR_ID,
      date: DATE,
      durationHours: 2,
      excludeBookingId: 'booking-1',
    });

    expect(available).toContain('10:00');
  });
});

describe('getAvailableScheduleDurations', () => {
  it('limits durations by closing time and nearby bookings', () => {
    const durations = getAvailableScheduleDurations({
      bookings: [baseBooking({ time: '12:00', durationHours: 1 })],
      courses: [],
      instructorId: INSTRUCTOR_ID,
      date: DATE,
      time: '10:00',
    });

    expect(durations).toEqual([1, 2]);
    expect(durations).not.toContain(3);
    expect(durations).not.toContain(4);
  });

  it('allows the longest duration when the schedule is free until closing', () => {
    const durations = getAvailableScheduleDurations({
      bookings: [],
      courses: [],
      instructorId: INSTRUCTOR_ID,
      date: DATE,
      time: '08:00',
    });

    expect(durations).toEqual([1, 2, 3, 4]);
  });

  it('ignores the occupied lesson when offering a longer duration for that same booking', () => {
    const durations = getAvailableScheduleDurations({
      bookings: [baseBooking({ id: 'booking-1', time: '10:00', durationHours: 1 })],
      courses: [],
      instructorId: INSTRUCTOR_ID,
      date: DATE,
      time: '10:00',
      excludeBookingId: 'booking-1',
    });

    expect(durations).toContain(1);
    expect(durations).toContain(2);
  });
});

describe('schedule constants', () => {
  it('defines hourly slots through 18:00 and closes at 19:00', () => {
    expect(SCHEDULE_TIME_SLOTS.at(-1)).toBe('18:00');
    expect(SCHEDULE_CLOSING_TIME_MINUTES).toBe(19 * 60);
  });
});

describe('configured resort operating hours', () => {
  const grid = resolveScheduleTimeGrid({ kind: 'configured', opensAt: '09:30', closesAt: '13:45' });
  const common = { bookings: [], courses: [], instructorId: INSTRUCTOR_ID, date: DATE, grid };

  it('uses exact opening and closing, including a non-bookable final fractional slot', () => {
    expect(grid.slots).toEqual(['09:30', '10:30', '11:30', '12:30', '13:30']);
    expect(getAvailableMoveTimeSlots({ ...common, durationHours: 1 })).toEqual([
      '09:30',
      '10:30',
      '11:30',
      '12:30',
    ]);
    expect(getAvailableScheduleDurations({ ...common, time: '09:30' })).toEqual([1, 2, 3, 4]);
    expect(getAvailableScheduleDurations({ ...common, time: '12:45' })).toEqual([1]);
    expect(getAvailableScheduleDurations({ ...common, time: '13:30' })).toEqual([]);
    expect(getAvailableScheduleDurations({ ...common, time: '08:30' })).toEqual([]);
  });

  it('opens a short workday only for management, without offering an hour-long booking', () => {
    const short = resolveScheduleTimeGrid({
      kind: 'configured',
      opensAt: '09:30',
      closesAt: '10:00',
    });
    expect(scheduleCanOpenSlot(short, '09:30')).toBe(true);
    expect(getAvailableScheduleDurations({ ...common, grid: short, time: '09:30' })).toEqual([]);
    expect(scheduleCanOpenSlot(grid, '13:30')).toBe(false);
  });

  it('does not offer slots which intersect an old entry crossing opening time', () => {
    const old = baseBooking({ time: '08:30', durationHours: 2 });
    expect(getAvailableMoveTimeSlots({ ...common, bookings: [old], durationHours: 1 })).toEqual([
      '10:30',
      '11:30',
      '12:30',
    ]);
  });

  it('preserves the legacy view before configuration and blocks additions if invalid', () => {
    expect(resolveScheduleTimeGrid({ kind: 'unconfigured' }).slots).toEqual(SCHEDULE_TIME_SLOTS);
    const invalid = resolveScheduleTimeGrid({ kind: 'invalid' });
    expect(getAvailableMoveTimeSlots({ ...common, grid: invalid, durationHours: 1 })).toEqual([]);
    expect(getAvailableScheduleDurations({ ...common, grid: invalid, time: '10:00' })).toEqual([]);
  });
});
