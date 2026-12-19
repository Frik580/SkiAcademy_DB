import { localCalendarInputToUtcDate } from './canonical/bookingCreation';
import {
  compareCanonicalTimestamps,
  timestampFromDate,
  type TimeInterval,
} from './canonical/primitives';
import { schoolCalendarDateAt } from './lessonBookingSeason';

/** One same-day interval, repeated daily in the current school time zone. */
export interface ResortOperatingHours {
  readonly opensAt: string;
  readonly closesAt: string;
}

export type ResolvedResortOperatingHours =
  | { readonly kind: 'unconfigured' }
  | { readonly kind: 'invalid' }
  | ({ readonly kind: 'configured' } & ResortOperatingHours);

export function resolveResortOperatingHours(value: unknown): ResolvedResortOperatingHours {
  if (value === undefined) return { kind: 'unconfigured' };
  if (!value || typeof value !== 'object') return { kind: 'invalid' };
  const { opensAt, closesAt } = value as Record<string, unknown>;
  const isTime = (time: unknown): time is string =>
    typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
  if (!isTime(opensAt) || !isTime(closesAt) || opensAt >= closesAt) return { kind: 'invalid' };
  return { kind: 'configured', opensAt, closesAt };
}

/** The entire interval must fit inside a single day's operating hours; closing is inclusive. */
export function isIntervalWithinResortOperatingHours(
  hours: ResolvedResortOperatingHours,
  interval: TimeInterval,
  timeZone: string
): boolean {
  if (hours.kind === 'unconfigured') return true;
  if (hours.kind === 'invalid') return false;
  try {
    const startsAt = new Date(
      interval.startsAt.seconds * 1000 + interval.startsAt.nanoseconds / 1e6
    );
    const localDate = schoolCalendarDateAt(startsAt, timeZone);
    const boundary = (localTime: string) => {
      const instant = localCalendarInputToUtcDate(
        { localDate, localTime, durationMinutes: 1 },
        timeZone
      );
      const wallTime = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(instant);
      if (schoolCalendarDateAt(instant, timeZone) !== localDate || wallTime !== localTime) {
        throw new Error('Invalid local operating-hours boundary');
      }
      return timestampFromDate(instant);
    };
    return (
      compareCanonicalTimestamps(interval.startsAt, boundary(hours.opensAt)) >= 0 &&
      compareCanonicalTimestamps(interval.endsAt, boundary(hours.closesAt)) <= 0 &&
      compareCanonicalTimestamps(interval.startsAt, interval.endsAt) < 0
    );
  } catch {
    return false;
  }
}
