import type { ResolvedResortOperatingHours } from '@ski-academy/shared-domain';
import { ProtectedImage } from '../../../media/ProtectedImage';
import { ScheduleConflictDay } from './ScheduleConflictDay';
import {
  scheduleDayEvents,
  scheduleDayNeedsList,
  scheduleIntervalsOverlap,
} from './scheduleDayViewPlacement';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Clock, Lock, Plus } from 'lucide-react';
import { Instructor, Booking, UserProfile, Course } from '../../../../types';
import { translateCourse, parseCourseDates } from '../../../../app/providers/LanguageContext';
import { useNotifications } from '../../../../features/notifications';
import { formatDateLocalYMD, getWeekRange, hourToMinutes } from './scheduleUtils';
import { parsePlannerLocalDateInput } from './scheduleDateInput';
import { dayViewBookingForSlot } from './scheduleDayViewPlacement';
import {
  isOutsideConfiguredHours,
  resolveScheduleTimeGrid,
  scheduleCanOpenSlot,
} from './scheduleOverlap';
import { ScheduleBookingCell } from './ScheduleBookingCell';
import { getScheduleCourseTitle } from './scheduleCoursePresentation';
import { ScheduleInstructorCell } from './ScheduleInstructorCell';
import { ScheduleTimetableCells } from './ScheduleTimetableCells';
import type {
  PlannerCreateOccupancyInput,
  ScheduleBooking,
  ScheduleInstructor,
} from './scheduleContracts';
import { useScheduleTranslations } from './useScheduleTranslations';
import { ScheduleToolbar, type ScheduleViewMode } from './ScheduleToolbar';
import {
  ScheduleSlotActionModal,
  type ActiveScheduleSlot,
  type ScheduleSlotActionModalHandle,
} from './ScheduleSlotActionModal';

interface ScheduleCalendarProps {
  operatingHours?: ResolvedResortOperatingHours;
  instructors: Instructor[];
  bookings: Booking[];
  courses: Course[];
  usersList: UserProfile[];
  adminProfile: UserProfile;
  onAddBooking?: (booking: PlannerCreateOccupancyInput) => Promise<void>;
  onRescheduleBooking?: (id: string, newDate: string, newTime: string) => Promise<void>;
  onReassignInstructor?: (
    id: string,
    newInstructor: Instructor,
    newDate?: string,
    newTime?: string,
    options?: { allowNegativeBalance?: boolean }
  ) => Promise<void>;
  onChangeBookingDuration?: (id: string, durationHours: number) => Promise<void>;
  onDeleteBooking?: (id: string) => Promise<void>;
  onCancelBooking: (id: string) => Promise<void>;
  onCompleteBooking?: (id: string) => Promise<void>;
  onLinkGuestBooking?: (bookingId: string, targetUserId: string) => Promise<void>;
  onOpenLessonDetail?: (bookingId: string) => void;
  onWindowChange?: (localDate: string, view: ScheduleViewMode) => void;
  onToday?: () => void;
  skipLegacyBalanceGate?: boolean;
  plannerDate?: string;
  plannerView?: ScheduleViewMode;
  focusBookingId?: string;
  onFocusConsumed?: () => void;
}

export const ScheduleCalendar: React.FC<ScheduleCalendarProps> = ({
  operatingHours,
  instructors,
  bookings,
  courses,
  usersList,
  adminProfile,
  onAddBooking,
  onRescheduleBooking,
  onReassignInstructor,
  onChangeBookingDuration,
  onDeleteBooking,
  onCancelBooking,
  onCompleteBooking,
  onLinkGuestBooking,
  onOpenLessonDetail,
  onWindowChange,
  onToday,
  skipLegacyBalanceGate = false,
  plannerDate,
  plannerView,
  focusBookingId,
  onFocusConsumed,
}) => {
  const { addNotification } = useNotifications();
  const { t, language } = useScheduleTranslations();

  const grid = useMemo(() => resolveScheduleTimeGrid(operatingHours), [operatingHours]);
  const isControlledWindow = plannerDate !== undefined && plannerView !== undefined;
  const [internalViewMode, setInternalViewMode] = useState<ScheduleViewMode>('day');
  const [internalCurrentDate, setInternalCurrentDate] = useState(new Date());
  const viewMode = plannerView ?? internalViewMode;
  const selectedDate = plannerDate ?? formatDateLocalYMD(internalCurrentDate);
  const currentDate = useMemo(() => parsePlannerLocalDateInput(selectedDate), [selectedDate]);
  const [activeSlotModal, setActiveSlotModal] = useState<ActiveScheduleSlot | null>(null);
  const slotActionModalRef = useRef<ScheduleSlotActionModalHandle>(null);

  useEffect(() => {
    if (!focusBookingId) return;
    const booking = bookings.find((item) => item.id === focusBookingId);
    const instructor = booking
      ? instructors.find((item) => item.id === booking.instructorId)
      : undefined;
    if (!booking || !instructor) return;
    setActiveSlotModal({
      instructor,
      time: booking.time,
      booking,
    });
    onFocusConsumed?.();
  }, [bookings, focusBookingId, instructors, onFocusConsumed]);

  const updatePlannerWindow = (nextDate: string, nextView: ScheduleViewMode) => {
    if (!isControlledWindow) {
      setInternalViewMode(nextView);
      setInternalCurrentDate(parsePlannerLocalDateInput(nextDate));
    }
    onWindowChange?.(nextDate, nextView);
  };

  useEffect(() => {
    if (isControlledWindow) return;
    onWindowChange?.(selectedDate, viewMode);
  }, [isControlledWindow, onWindowChange, selectedDate, viewMode]);

  const adjustDate = (days: number) => {
    const nextDate = new Date(currentDate);
    if (viewMode === 'week') {
      nextDate.setDate(nextDate.getDate() + days * 7);
    } else {
      nextDate.setDate(nextDate.getDate() + days);
    }
    updatePlannerWindow(formatDateLocalYMD(nextDate), viewMode);
  };

  const handleOpenSlotAction = (
    instructor: ScheduleInstructor,
    slotTime: string,
    existingBooking?: ScheduleBooking
  ) => {
    const fullInstructor = instructors.find((item) => item.id === instructor.id);
    const fullBooking = existingBooking
      ? bookings.find((item) => item.id === existingBooking.id)
      : undefined;

    if (!fullInstructor || (existingBooking && !fullBooking)) return;
    if (!existingBooking && !scheduleCanOpenSlot(grid, slotTime)) return;

    setActiveSlotModal({
      instructor: fullInstructor,
      time: slotTime,
      booking: fullBooking,
    });
  };

  const handleSlotDeleteClick = (id: string) => {
    slotActionModalRef.current?.requestDelete(id);
  };

  const { start: weekStart, end: weekEnd } = getWeekRange(currentDate);
  const weekDays: Date[] = Array.from({ length: 7 }).map(
    (_, i) => new Date(new Date(weekStart).setDate(weekStart.getDate() + i))
  );

  /**
   * The desktop calendar is intentionally a dense grid. On phones we expose
   * the same day as a sequence of coach cards, so actions remain reachable
   * without horizontal panning or pinch-to-zoom.
   */
  const mobileSchedule = (
    <div className="space-y-3 sm:hidden">
      {viewMode === 'week' && (
        <div
          className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]"
          role="tablist"
          aria-label={t('scheduleWeek')}
        >
          {weekDays.map((day) => {
            const dayValue = formatDateLocalYMD(day);
            const isSelected = dayValue === selectedDate;
            return (
              <button
                key={dayValue}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => updatePlannerWindow(formatDateLocalYMD(day), viewMode)}
                className={`min-w-16 shrink-0 border px-2 py-2 text-center type-button uppercase transition ${
                  isSelected
                    ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                    : 'border-[var(--border)] bg-[var(--card-bg)] text-[var(--ink-dim)]'
                }`}
              >
                <span className="block">
                  {day.toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-US', {
                    weekday: 'short',
                  })}
                </span>
                <span className="mt-0.5 block type-compact font-medium">{day.getDate()}</span>
              </button>
            );
          })}
        </div>
      )}

      {instructors.length === 0 ? (
        <div className="border border-[var(--border)] p-6 text-center type-compact text-slate-400">
          {t('noInstructorsAvailable')}
        </div>
      ) : (
        instructors.map((instructor) => {
          const events = scheduleDayEvents(bookings, courses, instructor.id, selectedDate);
          const hasConflict = scheduleDayNeedsList(events, grid);

          return (
            <section
              key={instructor.id}
              className={`border border-[var(--border)] bg-[var(--card-bg)] p-3 ${
                !instructor.isAvailable ? 'opacity-75' : ''
              }`}
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  {instructor.avatarUrl ? (
                    <ProtectedImage
                      src={instructor.avatarUrl}
                      alt=""
                      className="h-8 w-8 shrink-0 rounded-full object-cover"
                    />
                  ) : null}
                  <span className="truncate type-compact font-medium text-[var(--ink)]">
                    {instructor.name}
                  </span>
                </div>
                {!instructor.isAvailable && <Lock className="h-4 w-4 text-[var(--ink-dim)]" />}
              </div>

              {hasConflict ? (
                <ScheduleConflictDay
                  events={events}
                  grid={grid}
                  instructor={instructor}
                  instructors={instructors}
                  bookings={bookings}
                  usersList={usersList}
                  onOpenSlot={handleOpenSlotAction}
                  onDeleteSlot={handleSlotDeleteClick}
                />
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {grid.slots.map((time, slotIndex) => {
                    const slotBooking = dayViewBookingForSlot(
                      bookings,
                      instructor.id,
                      selectedDate,
                      time,
                      slotIndex,
                      grid
                    );
                    const booking = slotBooking?.startsHere ? slotBooking.booking : undefined;
                    if (booking) {
                      return (
                        <ScheduleBookingCell
                          key={time}
                          booking={booking}
                          instructor={instructor}
                          usersList={usersList}
                          onOpen={handleOpenSlotAction}
                          onDelete={handleSlotDeleteClick}
                        />
                      );
                    }

                    const start = hourToMinutes(time);
                    const courseEvent = events.find(
                      (event) =>
                        event.kind === 'course' &&
                        scheduleIntervalsOverlap(
                          start,
                          Math.min(start + 60, grid.endMinutes),
                          event.start,
                          event.end
                        )
                    );
                    const course = courseEvent?.kind === 'course' ? courseEvent.course : undefined;

                    if (course) {
                      return (
                        <div
                          key={time}
                          className="flex min-h-12 items-center gap-2 border border-violet-200/50 bg-violet-50/60 px-3 type-caption text-violet-800 dark:border-violet-900/40 dark:bg-violet-950/20 dark:text-violet-200"
                        >
                          <BookOpen className="h-3.5 w-3.5 shrink-0" />
                          <span className="min-w-0 truncate">
                            {getScheduleCourseTitle(course, language)}
                          </span>
                        </div>
                      );
                    }

                    const canCreate =
                      instructor.isAvailable && !slotBooking && scheduleCanOpenSlot(grid, time);

                    return (
                      <button
                        key={time}
                        type="button"
                        disabled={!canCreate}
                        onClick={() => handleOpenSlotAction(instructor, time)}
                        className="flex min-h-12 items-center justify-between border border-dashed border-[var(--border)] px-3 text-left type-button text-[var(--ink-dim)] transition enabled:hover:border-accent enabled:hover:bg-accent-muted disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <span>{time}</span>
                        {canCreate ? (
                          <Plus className="h-4 w-4" />
                        ) : (
                          <Lock className="h-3.5 w-3.5" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
  );

  return (
    <>
      <div className="space-y-4 transition-colors duration-300 w-full min-w-0 overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <ScheduleToolbar
            viewMode={viewMode}
            selectedDate={selectedDate}
            weekStart={weekStart}
            weekEnd={weekEnd}
            language={language}
            t={t}
            onViewModeChange={(nextView) => updatePlannerWindow(selectedDate, nextView)}
            onDateChange={(nextDate) => updatePlannerWindow(formatDateLocalYMD(nextDate), viewMode)}
            onAdjustDate={adjustDate}
            onToday={
              onToday ?? (() => updatePlannerWindow(formatDateLocalYMD(new Date()), viewMode))
            }
          />
        </div>

        {operatingHours?.kind === 'configured' && (
          <p className="type-caption text-[var(--ink-dim)]">
            {t('resortOperatingHoursRange')
              .replace('{start}', operatingHours.opensAt)
              .replace('{end}', operatingHours.closesAt)}
          </p>
        )}
        {operatingHours?.kind === 'invalid' && (
          <p role="alert" className="type-caption text-amber-700 dark:text-amber-400">
            {t('resortOperatingHoursInvalid')}
          </p>
        )}
        {mobileSchedule}

        {/* Dense timetable remains available on tablet and desktop. */}
        {viewMode === 'day' ? (
          <div className="hidden overflow-x-auto rounded-none border border-[var(--border)] sm:block">
            <table
              className="w-full border-collapse table-fixed"
              style={{ minWidth: 180 + 95 * grid.slots.length }}
            >
              <thead>
                <tr className="bg-slate-50/50 dark:bg-slate-800/20 border-b border-slate-200/50 dark:border-slate-800/40 type-caption text-slate-400 dark:text-slate-500 uppercase">
                  <th className="w-[180px] p-3 text-left font-bold">{t('coachLabel')}</th>
                  {grid.slots.map((time) => (
                    <th
                      key={time}
                      className="p-3 text-center font-bold w-[95px] border-l border-slate-200/50 dark:border-slate-800/40"
                    >
                      {time}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/40">
                {instructors.length === 0 ? (
                  <tr>
                    <td
                      colSpan={1 + grid.slots.length}
                      className="p-8 text-center type-compact text-slate-400"
                    >
                      {t('noInstructorsAvailable')}
                    </td>
                  </tr>
                ) : (
                  instructors.map((ins) => (
                    <tr
                      key={ins.id}
                      className={`hover:bg-black/5 dark:hover:bg-white/5 transition duration-150 ${!ins.isAvailable ? 'bg-black/5' : ''}`}
                    >
                      {/* Instructor Profile Header */}
                      <ScheduleInstructorCell instructor={ins} language={language} t={t} />
                      <ScheduleTimetableCells
                        grid={grid}
                        instructor={ins}
                        selectedDate={selectedDate}
                        instructors={instructors}
                        bookings={bookings}
                        courses={courses}
                        usersList={usersList}
                        onOpenSlot={handleOpenSlotAction}
                        onDeleteSlot={handleSlotDeleteClick}
                      />
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="hidden overflow-x-auto rounded-none border border-[var(--border)] sm:block">
            <table className="w-full min-w-[1100px] border-collapse table-fixed">
              <thead>
                <tr className="bg-slate-50/50 dark:bg-slate-800/20 border-b border-slate-200/50 dark:border-slate-800/40 type-caption text-slate-400 dark:text-slate-500 uppercase">
                  <th className="w-[180px] p-3 text-left font-bold">{t('coachLabel')}</th>
                  {weekDays.map((day) => (
                    <th
                      key={day.toISOString()}
                      className="p-3 text-center font-bold border-l border-slate-200/50 dark:border-slate-800/40"
                    >
                      {day.toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-US', {
                        weekday: 'short',
                        day: 'numeric',
                      })}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/40">
                {instructors.map((ins) => (
                  <tr
                    key={ins.id}
                    className={`hover:bg-black/5 dark:hover:bg-white/5 transition duration-150 ${!ins.isAvailable ? 'bg-black/5' : ''}`}
                  >
                    <ScheduleInstructorCell instructor={ins} language={language} t={t} />
                    {weekDays.map((day) => {
                      const dayStr = formatDateLocalYMD(day);
                      const dayBookings = bookings.filter(
                        (b) =>
                          b.instructorId === ins.id &&
                          b.date === dayStr &&
                          b.status !== 'cancelled' &&
                          !b.isDeleted
                      );
                      const dayCourses = (courses || []).filter((c) => {
                        if (!c.instructorIds || !c.instructorIds.includes(ins.id)) return false;
                        const { start: cStart, end: cEnd } = parseCourseDates(c.dates);
                        const startStr = formatDateLocalYMD(cStart);
                        const endStr = formatDateLocalYMD(cEnd);
                        return dayStr >= startStr && dayStr <= endStr;
                      });

                      const combinedEvents = [
                        ...dayBookings.map((b) => ({
                          type: 'booking' as const,
                          time: b.time,
                          outside: isOutsideConfiguredHours(
                            grid,
                            hourToMinutes(b.time),
                            hourToMinutes(b.time) + b.durationHours * 60
                          ),
                          data: b,
                          id: b.id,
                        })),
                        ...dayCourses.map((c) => {
                          const { startTime, endTime } = parseCourseDates(c.dates);
                          return {
                            type: 'course' as const,
                            time: startTime,
                            outside: isOutsideConfiguredHours(
                              grid,
                              hourToMinutes(startTime),
                              hourToMinutes(endTime)
                            ),
                            data: c,
                            id: `course_event_${c.id}`,
                          };
                        }),
                      ].sort((a, b) => a.time.localeCompare(b.time));

                      return (
                        <td
                          key={dayStr}
                          className="p-1 align-top border-l border-slate-200/50 dark:border-slate-800/40 min-h-24"
                        >
                          <div className="space-y-1">
                            {[false, true].map((outside) => {
                              const items = combinedEvents.filter(
                                (item) => item.outside === outside
                              );
                              if (items.length === 0) return null;
                              return (
                                <section
                                  key={String(outside)}
                                  aria-label={outside ? t('scheduleOutsideResortHours') : undefined}
                                  className={
                                    outside
                                      ? 'space-y-1 border border-amber-500/40 p-1'
                                      : 'space-y-1'
                                  }
                                >
                                  {outside && (
                                    <p className="type-caption font-semibold text-amber-700 dark:text-amber-400">
                                      {t('scheduleOutsideResortHours')}
                                    </p>
                                  )}
                                  {items.map((item) => {
                                    if (item.type === 'booking') {
                                      return (
                                        <div key={item.id}>
                                          <ScheduleBookingCell
                                            booking={item.data}
                                            instructor={ins}
                                            usersList={usersList}
                                            onOpen={handleOpenSlotAction}
                                            onDelete={handleSlotDeleteClick}
                                          />
                                        </div>
                                      );
                                    } else {
                                      const courseOverlap = item.data;
                                      const courseBookings = bookings.filter(
                                        (b) =>
                                          b.instructorId === `course_${courseOverlap.id}` &&
                                          b.status !== 'cancelled' &&
                                          !b.isDeleted
                                      );
                                      const bookedCount = courseBookings.length;
                                      const enrolledNames = courseBookings
                                        .map((b) => {
                                          const u = usersList.find((usr) => usr.uid === b.userId);
                                          return (
                                            u?.displayName ||
                                            u?.email ||
                                            b.guestName ||
                                            (b.isGuest || b.userId?.startsWith('guest_')
                                              ? b.guestName
                                                ? `${b.guestName} (${t('guestBadge')})`
                                                : t('guestBadge')
                                              : b.userId)
                                          );
                                        })
                                        .filter(Boolean);

                                      return (
                                        <div
                                          key={item.id}
                                          onClick={() => {
                                            const otherGuides =
                                              courseOverlap.instructorIds?.filter(
                                                (id) => id !== ins.id
                                              ) || [];
                                            const guideNamesStr = otherGuides
                                              .map(
                                                (id) =>
                                                  instructors.find((i) => i.id === id)?.name || id
                                              )
                                              .join(', ');
                                            const guidesDetail = guideNamesStr
                                              ? ` ${t('withGuidesPrefix')} ${guideNamesStr}${t('withGuidesSuffix')}`
                                              : '';
                                            const enrolledDetailsStr =
                                              enrolledNames.length > 0
                                                ? `\n${t('clientsEnrolledPrefix')} ${enrolledNames.join(', ')}`
                                                : `\n${t('noClientsEnrolled')}`;
                                            addNotification(
                                              'info',
                                              courseOverlap.title,
                                              `${t('groupCourseInfoPrefix')} "${courseOverlap.title}"${guidesDetail}. ${t('groupCourseScheduled')}: ${courseOverlap.dates}\n${t('groupCourseSeats')}: ${courseOverlap.availableSeats} / ${courseOverlap.totalSeats}` +
                                                enrolledDetailsStr
                                            );
                                          }}
                                          className="relative group/cell min-h-14 border border-violet-200/40 dark:border-violet-900/30 bg-violet-50/60 dark:bg-violet-950/15 hover:border-violet-400 dark:hover:border-violet-700 text-violet-950 dark:text-violet-200 rounded-xl px-2.5 py-1 flex flex-col justify-center transition type-caption cursor-pointer"
                                        >
                                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                                            <div className="font-bold truncate text-violet-900 dark:text-violet-200 flex items-center gap-1.5 w-full">
                                              <BookOpen className="w-3.5 h-3.5 text-violet-500 shrink-0" />
                                              <span className="truncate">
                                                {translateCourse(courseOverlap, language).title}
                                              </span>
                                              <span className="type-caption bg-violet-100 dark:bg-violet-900/40 border border-violet-250/45 dark:border-violet-800 text-violet-700 dark:text-violet-300 px-1 py-0.2 uppercase font-medium shrink-0 ml-auto">
                                                {t('courseLabelShort')}
                                              </span>
                                            </div>
                                          </div>
                                          <div className="type-caption flex items-center gap-1 mt-0.5 text-violet-600 dark:text-violet-400">
                                            <Clock className="w-3 h-3 shrink-0 text-violet-400 dark:text-violet-500" />
                                            <span>
                                              {item.time} ({courseOverlap.availableSeats}/
                                              {courseOverlap.totalSeats}) • {bookedCount}{' '}
                                              {t('enrolledLabel')}
                                            </span>
                                          </div>
                                        </div>
                                      );
                                    }
                                  })}
                                </section>
                              );
                            })}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ScheduleSlotActionModal
        grid={grid}
        ref={slotActionModalRef}
        activeSlot={activeSlotModal}
        selectedDate={selectedDate}
        instructors={instructors}
        bookings={bookings}
        courses={courses}
        usersList={usersList}
        adminProfile={adminProfile}
        onClose={() => setActiveSlotModal(null)}
        onAddBooking={onAddBooking}
        onRescheduleBooking={onRescheduleBooking}
        onReassignInstructor={onReassignInstructor}
        onChangeBookingDuration={onChangeBookingDuration}
        onDeleteBooking={onDeleteBooking}
        onCancelBooking={onCancelBooking}
        onCompleteBooking={onCompleteBooking}
        onLinkGuestBooking={onLinkGuestBooking}
        onOpenLessonDetail={onOpenLessonDetail}
        skipLegacyBalanceGate={skipLegacyBalanceGate}
      />
    </>
  );
};
