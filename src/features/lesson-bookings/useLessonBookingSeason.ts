import { useMemo } from 'react';
import {
  isLessonBookingDateInSeason,
  isIntervalWithinResortOperatingHours,
  resolveResortOperatingHours,
  isLessonBookingIntervalInSeason,
  resolveBookingScheduleFromCalendarInput,
  resolveLessonBookingSeason,
  schoolCalendarDateAt,
} from '@ski-academy/shared-domain';
import { useSchoolTimeZone } from '../settings/schoolTimeZone';
import { useLanguage } from '../../app/providers/LanguageContext';

const unconfigured = resolveLessonBookingSeason(undefined);
const unconfiguredHours = resolveResortOperatingHours(undefined);

/** Uses the existing shared resort-config subscription; no polling or extra listener. */
export function useLessonBookingSeason(
  inputTimeZone?: string,
  options: { readonly allowPastDates?: boolean; readonly unchangedInterval?: boolean } = {}
) {
  const school = useSchoolTimeZone();
  const { t } = useLanguage();
  const season = school.season ?? unconfigured;
  const hours = options.unchangedInterval
    ? unconfiguredHours
    : (school.operatingHours ?? unconfiguredHours);
  const today = schoolCalendarDateAt(new Date(), school.timeZone);
  return useMemo(() => {
    const minimumSchoolDate = options.allowPastDates
      ? season.kind === 'configured'
        ? season.startDate
        : ''
      : season.kind === 'configured' && season.startDate > today
        ? season.startDate
        : today;
    const maximumSchoolDate = season.kind === 'configured' ? season.endDate : undefined;
    // Existing bookings retain their occurrence zone after a school-zone change. Project
    // calendar bounds into that input zone; exact slot checks still use current school dates.
    const projectDate = (date: string, end: boolean) => {
      if (!inputTimeZone || inputTimeZone === school.timeZone) return date;
      const { interval } = resolveBookingScheduleFromCalendarInput(
        {
          localDate: date,
          localTime: end ? '23:59' : '00:00',
          durationMinutes: 1,
        },
        school.timeZone
      );
      const stamp = end ? interval.endsAt : interval.startsAt;
      return schoolCalendarDateAt(
        new Date(stamp.seconds * 1000 + stamp.nanoseconds / 1_000_000 - (end ? 1 : 0)),
        inputTimeZone
      );
    };
    const minDate = minimumSchoolDate ? projectDate(minimumSchoolDate, false) : '';
    const maxDate = maximumSchoolDate ? projectDate(maximumSchoolDate, true) : undefined;
    const disabled =
      !school.ready ||
      season.kind === 'invalid' ||
      hours.kind === 'invalid' ||
      Boolean(maximumSchoolDate && maximumSchoolDate < minimumSchoolDate);
    const seasonMessage =
      season.kind === 'configured'
        ? t('bookingSeasonRange')
            .replace('{start}', season.startDate)
            .replace('{end}', season.endDate)
        : season.kind === 'invalid'
          ? t('bookingSeasonInvalid')
          : '';
    const hoursMessage =
      hours.kind === 'configured'
        ? t('resortOperatingHoursRange')
            .replace('{start}', hours.opensAt)
            .replace('{end}', hours.closesAt)
        : hours.kind === 'invalid'
          ? t('resortOperatingHoursInvalid')
          : '';
    const message = [seasonMessage, hoursMessage].filter(Boolean).join(' · ');
    return {
      minDate,
      maxDate,
      disabled,
      message,
      dateAllowed: (date: string) =>
        !disabled &&
        date >= minDate &&
        (inputTimeZone && inputTimeZone !== school.timeZone
          ? !maxDate || date <= maxDate
          : isLessonBookingDateInSeason(season, date)),
      allows: (
        date: string,
        time: string,
        durationMinutes: number,
        inputTimeZone = school.timeZone
      ) => {
        if (disabled || !date || !time) return false;
        try {
          const { interval } = resolveBookingScheduleFromCalendarInput(
            { localDate: date, localTime: time, durationMinutes },
            inputTimeZone
          );
          return (
            isLessonBookingIntervalInSeason(season, interval, school.timeZone) &&
            isIntervalWithinResortOperatingHours(hours, interval, school.timeZone)
          );
        } catch {
          return false;
        }
      },
    };
  }, [
    school.ready,
    school.timeZone,
    season,
    hours,
    t,
    today,
    inputTimeZone,
    options.allowPastDates,
  ]);
}
