import { describe, expect, it } from 'vitest';
import { resolveBookingScheduleFromCalendarInput } from './canonical/bookingCreation';
import {
  isIntervalWithinResortOperatingHours,
  resolveResortOperatingHours,
} from './resortOperatingHours';

const hours = resolveResortOperatingHours({ opensAt: '09:00', closesAt: '17:00' });
const interval = (localTime: string, durationMinutes: number, zone = 'Asia/Almaty') =>
  resolveBookingScheduleFromCalendarInput(
    { localDate: '2027-01-15', localTime, durationMinutes },
    zone
  ).interval;

describe('daily resort operating hours', () => {
  it.each([
    ['08:59', 60, false],
    ['09:00', 60, true],
    ['16:00', 60, true],
    ['16:01', 60, false],
    ['17:00', 60, false],
    ['09:00', 1440, false],
  ] as const)('checks whole interval %s + %s', (start, duration, expected) => {
    expect(
      isIntervalWithinResortOperatingHours(hours, interval(start, duration), 'Asia/Almaty')
    ).toBe(expected);
  });
  it('uses resort time rather than the submitting local time', () => {
    expect(
      isIntervalWithinResortOperatingHours(hours, interval('04:00', 60, 'UTC'), 'Asia/Almaty')
    ).toBe(true);
    expect(
      isIntervalWithinResortOperatingHours(hours, interval('12:01', 60, 'UTC'), 'Asia/Almaty')
    ).toBe(false);
  });
  it.each([
    null,
    {},
    { opensAt: '9:00', closesAt: '17:00' },
    { opensAt: '09:00', closesAt: '09:00' },
    { opensAt: '22:00', closesAt: '02:00' },
  ])('fails closed for %j', (value) => {
    expect(
      isIntervalWithinResortOperatingHours(
        resolveResortOperatingHours(value),
        interval('09:00', 60),
        'Asia/Almaty'
      )
    ).toBe(false);
  });
  it('preserves existing behavior until configured', () => {
    expect(
      isIntervalWithinResortOperatingHours(
        resolveResortOperatingHours(undefined),
        interval('08:00', 60),
        'Asia/Almaty'
      )
    ).toBe(true);
  });
});
