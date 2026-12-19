import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LanguageProvider } from '../../src/app/providers/LanguageContext';
import { ScheduleSlotActionModal } from '../../src/features/admin/components/schedule/ScheduleSlotActionModal';
import { resolveScheduleTimeGrid } from '../../src/features/admin/components/schedule/scheduleOverlap';
import type { Booking, Instructor, UserProfile } from '../../src/types';

const hours = { kind: 'configured', opensAt: '09:30', closesAt: '13:45' } as const;
vi.mock('../../src/features/settings/schoolTimeZone', () => ({
  useSchoolTimeZone: () => ({
    ready: true,
    timeZone: 'Asia/Almaty',
    operatingHours: { kind: 'configured', opensAt: '09:30', closesAt: '13:45' },
  }),
}));
const notify = vi.hoisted(() => vi.fn());
vi.mock('../../src/features/notifications', () => ({
  useNotifications: () => ({ addNotification: notify }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const instructor = { id: 'coach', name: 'Coach', isAvailable: true } as Instructor;
const base = {
  selectedDate: '2026-10-22',
  instructors: [instructor],
  bookings: [],
  courses: [],
  usersList: [],
  adminProfile: { uid: 'admin' } as UserProfile,
  onCancelBooking: vi.fn(),
  onClose: vi.fn(),
  grid: resolveScheduleTimeGrid(hours),
};

describe('planner slot action operating hours', () => {
  it('blocks the actual configured working day rather than the old default hours', async () => {
    const onAddBooking = vi.fn().mockResolvedValue(undefined);
    render(
      <LanguageProvider>
        <ScheduleSlotActionModal
          {...base}
          activeSlot={{ instructor, time: '11:30' }}
          onAddBooking={onAddBooking}
        />
      </LanguageProvider>
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Day Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Schedule' }));
    await waitFor(() => expect(onAddBooking).toHaveBeenCalledTimes(1));
    expect(onAddBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'system_block_day_off',
        time: '09:30',
        durationHours: 4.25,
      })
    );
  });

  it('does not silently move the old booking, and moves before shortening when necessary', async () => {
    const booking: Booking = {
      id: 'old_booking',
      userId: 'client',
      instructorId: instructor.id,
      instructorName: instructor.name,
      instructorAvatar: '',
      date: base.selectedDate,
      time: '08:00',
      durationHours: 2,
      totalPrice: 100,
      status: 'confirmed',
      difficulty: 'beginner',
    };
    const calls: string[] = [];
    const onRescheduleBooking = vi.fn(async () => {
      calls.push('move');
    });
    const onChangeBookingDuration = vi.fn(async () => {
      calls.push('duration');
    });
    render(
      <LanguageProvider>
        <ScheduleSlotActionModal
          {...base}
          activeSlot={{ instructor, time: booking.time, booking }}
          bookings={[booking]}
          onRescheduleBooking={onRescheduleBooking}
          onChangeBookingDuration={onChangeBookingDuration}
        />
      </LanguageProvider>
    );
    const dialog = screen.getByRole('dialog');
    const [time, duration] = within(dialog).getAllByRole('combobox');
    expect(time).toHaveValue('08:00');
    // Shortening at 08:00 cannot fit; the UI chooses a valid new start.
    fireEvent.change(duration!, { target: { value: '1' } });
    expect(time).toHaveValue('09:30');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Move' }));
    await waitFor(() => expect(calls).toEqual(['move', 'duration']));
    expect(onRescheduleBooking).toHaveBeenCalledWith(booking.id, booking.date, '09:30');
    expect(onChangeBookingDuration).toHaveBeenCalledWith(booking.id, 1);
  });
});
