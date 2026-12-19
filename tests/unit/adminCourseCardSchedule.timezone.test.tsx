import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AggregateRevisionSchema,
  CourseIdSchema,
  timestampFromDate,
  type AdminCourseListItem,
  type AdminCourseReadModel,
} from '@ski-academy/shared-domain';
import type { TranslationKey } from '../../src/app/providers/LanguageContext';
import { CoursesManager } from '../../src/features/admin';
import { CanonicalCourseDatabaseList } from '../../src/features/admin/components/courses/CanonicalCourseDatabaseList';
import {
  formatAdminCourseScheduleTimeLabel,
  mapAdminCourseToTableCourse,
  resolveAdminCourseScheduleTime,
  type AdminCourseScheduleTime,
} from '../../src/features/admin/components/courses/adminCourseTableMapping';
import { translateCourse } from '../../src/lib/i18n/contentTranslation';
import { parseCourseDates, splitCourseDates } from '../../src/lib/i18n/courseDates';
import { translations } from '../../src/lib/i18n/translations';
import type { Course } from '../../src/types';

/**
 * DEF-07G-02 regression + approved Admin catalogue schedule rules.
 * Source: the Admin catalogue card rendered 09:00–13:00 for a course whose only
 * CourseDay is 11 Dec 2026, 10:00–11:00 Asia/Almaty. The card now shows the actual
 * CourseDay schedule; translateCourse never fabricates parser placeholder times.
 */

const queryAdminCourseReadModels = vi.fn();
const queryAdminIdentityReadModels = vi.fn();
const queryAdminCourseEnrollmentReadModels = vi.fn();

vi.mock('../../src/features/settings/schoolTimeZone', () => ({
  useSchoolTimeZone: () => ({
    ready: true,
    timeZone: 'Asia/Almaty',
    operatingHours: { kind: 'unconfigured' },
  }),
}));

vi.mock('../../src/app/providers/LanguageContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/app/providers/LanguageContext')>();
  return {
    ...actual,
    useLanguage: () => ({
      t: (key: TranslationKey) => translations.ru[key] ?? key,
      language: 'ru' as const,
    }),
  };
});

vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryAdminCourseReadModels: (...args: unknown[]) => queryAdminCourseReadModels(...args),
  queryAdminIdentityReadModels: (...args: unknown[]) => queryAdminIdentityReadModels(...args),
  queryAdminCourseEnrollmentReadModels: (...args: unknown[]) =>
    queryAdminCourseEnrollmentReadModels(...args),
}));

vi.mock('../../src/lib/canonical/canonicalCommandClient', () => ({
  executeAuthenticatedCanonicalCommand: vi.fn(),
}));

vi.mock('../../src/features/admin/courses/adminCoursesRevisionCoordinator', () => ({
  registerAdminCoursesRevisionListener: () => () => {},
  registerAdminCoursesRevisionFromCommand: vi.fn(),
  resetAdminCoursesRevisionCoordinatorForTests: vi.fn(),
}));

vi.mock('../../src/features/admin/finance/adminFinanceRevisionCoordinator', () => ({
  registerAdminFinanceRevisionListener: () => () => {},
  registerAdminFinanceRevisionFromCommand: vi.fn(),
  resetAdminFinanceRevisionCoordinatorForTests: vi.fn(),
}));

const createdAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const courseId = CourseIdSchema.parse('course_card_timezone_01');
const instructorId = 'instructor_card_timezone_01';
const LABELS = { groupSchedule: 'Групповое расписание', noSchedule: 'Нет расписания' } as const;

const BROWSER_TIME_ZONES = [
  'Asia/Almaty',
  'UTC',
  'Asia/Bishkek',
  'Europe/Moscow',
  'America/New_York',
] as const;

const originalTz = process.env.TZ;

afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

type DayInput = readonly [startsAtIso: string, endsAtIso: string, dayOrder: number];

function courseDay([startsAtIso, endsAtIso, dayOrder]: DayInput, timeZone = 'Asia/Almaty') {
  return {
    courseId,
    courseDayId: `course_day_${dayOrder}`,
    dayOrder,
    interval: {
      startsAt: timestampFromDate(new Date(startsAtIso)),
      endsAt: timestampFromDate(new Date(endsAtIso)),
    },
    timeZone,
    actualInstructorIds: [instructorId],
    revision: AggregateRevisionSchema.parse(1),
    createdAt,
    updatedAt: createdAt,
    audit: {
      createdByCommandId: 'command_seed',
      lastChangedByCommandId: 'command_seed',
      correlationId: 'correlation_card_timezone_01',
    },
  };
}

function baseRow(): AdminCourseListItem {
  return {
    courseId,
    title: 'CA-SEC-07G Course',
    lifecycle: 'active',
    price: 1,
    capacity: { totalSeats: 2, availableSeats: 2, occupiedConfirmedSeats: 0 },
    revision: AggregateRevisionSchema.parse(1),
    scheduleRevision: AggregateRevisionSchema.parse(1),
    instructorRosterIds: [instructorId],
    instructors: [{ instructorId, name: 'Coach' }],
    catalogContent: {
      status: 'present',
      content: {
        courseId,
        revision: 1,
        duration: '1h',
        description: 'Course',
        dates: '',
        bgImageUrl: 'https://example.com/course.webp',
      },
    },
    authorizedActions: [],
    createdAt,
    updatedAt: createdAt,
  } as AdminCourseListItem;
}

/** Compact v2 list row: first/last CourseDay only (R.2E). */
function compactRow(
  firstStartsAtIso: string,
  firstEndsAtIso: string,
  lastStartsAtIso: string,
  timeZone: string,
  courseDayCount = 1
): AdminCourseListItem {
  return {
    ...baseRow(),
    scheduleSummary: {
      courseDayCount,
      startsAt: timestampFromDate(new Date(firstStartsAtIso)),
      firstDayEndsAt: timestampFromDate(new Date(firstEndsAtIso)),
      lastDayStartsAt: timestampFromDate(new Date(lastStartsAtIso)),
      timeZone,
    },
  } as AdminCourseListItem;
}

/** Detail / compatibility row with the full CourseDays list. */
function fullRow(days: readonly DayInput[], timeZone = 'Asia/Almaty'): AdminCourseReadModel {
  return {
    ...baseRow(),
    courseDays: days.map((day) => courseDay(day, timeZone)),
    activeEnrollmentCount: 0,
    totalEnrollmentCount: 0,
    provisioning: { status: 'complete', fingerprint: 'a'.repeat(64) },
  } as AdminCourseReadModel;
}

/** Admin card secondary line exactly as CanonicalCourseDatabaseList builds it. */
function cardLine(row: AdminCourseListItem | AdminCourseReadModel): string {
  const dates = translateCourse(mapAdminCourseToTableCourse(row), 'ru').dates;
  const time = formatAdminCourseScheduleTimeLabel(resolveAdminCourseScheduleTime(row), LABELS);
  return [dates, time].filter(Boolean).join(' · ');
}

const ALMATY_SINGLE = compactRow(
  '2026-12-11T05:00:00.000Z',
  '2026-12-11T06:00:00.000Z',
  '2026-12-11T05:00:00.000Z',
  'Asia/Almaty'
);

describe('Admin catalogue card: actual CourseDay schedule', () => {
  it('Test 1 — one-day course shows its real date and interval, never 09:00–13:00', () => {
    expect(cardLine(ALMATY_SINGLE)).toBe('11 Декабря 2026 · 10:00–11:00');
    expect(cardLine(ALMATY_SINGLE)).not.toContain('09:00');
    expect(cardLine(fullRow([['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1]]))).toBe(
      '11 Декабря 2026 · 10:00–11:00'
    );
  });

  it('Test 2 — full multi-day list with identical local intervals shows the common interval', () => {
    const row = fullRow([
      ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
      ['2026-12-12T05:00:00.000Z', '2026-12-12T06:00:00.000Z', 2],
      ['2026-12-13T05:00:00.000Z', '2026-12-13T06:00:00.000Z', 3],
    ]);
    expect(cardLine(row)).toBe('11 - 13 Декабря 2026 · 10:00–11:00');
  });

  it('Test 3 — a different start time yields the group schedule, not the first-day time', () => {
    const row = fullRow([
      ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
      ['2026-12-12T07:00:00.000Z', '2026-12-12T08:00:00.000Z', 2],
      ['2026-12-13T05:00:00.000Z', '2026-12-13T06:00:00.000Z', 3],
    ]);
    expect(cardLine(row)).toBe('11 - 13 Декабря 2026 · Групповое расписание');
    expect(cardLine(row)).not.toContain('10:00');
  });

  it('Test 4 — a different end time yields the group schedule', () => {
    const row = fullRow([
      ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
      ['2026-12-12T05:00:00.000Z', '2026-12-12T07:00:00.000Z', 2],
    ]);
    expect(resolveAdminCourseScheduleTime(row)).toEqual({ kind: 'group' });
  });

  it('Test 5 — unsorted CourseDays give the right range and rule without mutating input', () => {
    const uniform = fullRow([
      ['2026-12-13T05:00:00.000Z', '2026-12-13T06:00:00.000Z', 3],
      ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
      ['2026-12-12T05:00:00.000Z', '2026-12-12T06:00:00.000Z', 2],
    ]);
    const orderBefore = uniform.courseDays.map((day) => day.dayOrder);
    expect(cardLine(uniform)).toBe('11 - 13 Декабря 2026 · 10:00–11:00');
    expect(uniform.courseDays.map((day) => day.dayOrder)).toEqual(orderBefore);

    const varied = fullRow([
      ['2026-12-13T05:00:00.000Z', '2026-12-13T06:00:00.000Z', 3],
      ['2026-12-12T07:00:00.000Z', '2026-12-12T08:00:00.000Z', 2],
      ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
    ]);
    expect(cardLine(varied)).toBe('11 - 13 Декабря 2026 · Групповое расписание');
  });

  it('Test 6 — no CourseDays: no fabricated interval, existing no-schedule state', () => {
    const row = fullRow([]);
    expect(resolveAdminCourseScheduleTime(row)).toEqual({ kind: 'none' });
    expect(resolveAdminCourseScheduleTime(baseRow())).toEqual({ kind: 'none' });
    expect(cardLine(row)).toBe('Нет расписания');
    expect(cardLine(row)).not.toMatch(/\d{2}:\d{2}/);
  });

  it('compact multi-day row is group even when first and last day times match (middle day unknown)', () => {
    // 11 Dec 10:00–11:00, (12 Dec unknown middle day), 13 Dec starting 10:00.
    const row = compactRow(
      '2026-12-11T05:00:00.000Z',
      '2026-12-11T06:00:00.000Z',
      '2026-12-13T05:00:00.000Z',
      'Asia/Almaty',
      3
    );
    expect(cardLine(row)).toBe('11 - 13 Декабря 2026 · Групповое расписание');
  });

  it('full list: same first/last interval but a different middle day is group', () => {
    const row = fullRow([
      ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
      ['2026-12-12T09:00:00.000Z', '2026-12-12T10:00:00.000Z', 2],
      ['2026-12-13T05:00:00.000Z', '2026-12-13T06:00:00.000Z', 3],
    ]);
    expect(resolveAdminCourseScheduleTime(row)).toEqual({ kind: 'group' });
  });

  it.each(BROWSER_TIME_ZONES)(
    'Test 7 — Asia/Almaty course is browser-timezone independent (browser %s)',
    (browserTimeZone) => {
      process.env.TZ = browserTimeZone;
      expect(cardLine(ALMATY_SINGLE)).toBe('11 Декабря 2026 · 10:00–11:00');
      expect(
        cardLine(
          fullRow([
            ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
            ['2026-12-12T05:00:00.000Z', '2026-12-12T06:00:00.000Z', 2],
          ])
        )
      ).toBe('11 - 12 Декабря 2026 · 10:00–11:00');
    }
  );

  it.each(BROWSER_TIME_ZONES)(
    'Test 8/9 — other course timezone on a UTC day boundary keeps local date and time (browser %s)',
    (browserTimeZone) => {
      process.env.TZ = browserTimeZone;
      // 11 Dec 2026, 23:00–23:30 America/New_York == 12 Dec 04:00–04:30 UTC.
      const compact = compactRow(
        '2026-12-12T04:00:00.000Z',
        '2026-12-12T04:30:00.000Z',
        '2026-12-12T04:00:00.000Z',
        'America/New_York'
      );
      expect(cardLine(compact)).toBe('11 Декабря 2026 · 23:00–23:30');
      // Same instants in Europe/Moscow (UTC+3) are 12 Dec 07:00–07:30: not a fixed offset.
      const moscow = fullRow(
        [['2026-12-12T04:00:00.000Z', '2026-12-12T04:30:00.000Z', 1]],
        'Europe/Moscow'
      );
      expect(cardLine(moscow)).toBe('12 Декабря 2026 · 07:00–07:30');
    }
  );

  it('Test 10 — range across month and year boundary', () => {
    const row = fullRow([
      ['2026-12-31T05:00:00.000Z', '2026-12-31T06:00:00.000Z', 1],
      ['2027-01-01T05:00:00.000Z', '2027-01-01T06:00:00.000Z', 2],
    ]);
    expect(cardLine(row)).toBe('31 Декабря 2026 - 1 Января 2027 · 10:00–11:00');
  });
});

describe('Legacy date strings and course form defaults (DEF-07G-02 preserved)', () => {
  it('Test 11 — translateCourse does not append 09:00–13:00 to a date-only string', () => {
    const course = { title: 'X', duration: '', dates: '11.12.2026' } as Course;
    expect(translateCourse(course, 'ru').dates).toBe('11 Декабря 2026');
    expect(translateCourse(course, 'en').dates).toBe('December 11, 2026');
    expect(splitCourseDates(translateCourse(course, 'ru').dates, 'ru').timePart).toBe(
      'Групповое расписание'
    );
  });

  it('Test 12 — legacy presentation dates with an explicit interval keep that interval', () => {
    const course = { title: 'X', duration: '', dates: '01.09.2026, 12:00 - 14:00' } as Course;
    expect(translateCourse(course, 'ru').dates).toBe('1 Сентября 2026, 12:00 - 14:00');
  });

  it('Test 13 — course form parser keeps its 09:00–13:00 creation defaults, flagged as implicit', () => {
    const dateOnly = parseCourseDates('11.12.2026');
    expect(dateOnly.startTime).toBe('09:00');
    expect(dateOnly.endTime).toBe('13:00');
    expect(dateOnly.hasExplicitTime).toBe(false);
    const explicit = parseCourseDates('01.09.2026, 12:00 - 14:00');
    expect(explicit.startTime).toBe('12:00');
    expect(explicit.hasExplicitTime).toBe(true);
  });
});

describe('Test 14 — rendered Admin catalogue', () => {
  function renderList(rows: ReadonlyArray<AdminCourseListItem | AdminCourseReadModel>) {
    const labels = new Map<string, AdminCourseScheduleTime>(
      rows.map((row) => [row.courseId, resolveAdminCourseScheduleTime(row)])
    );
    render(
      <CanonicalCourseDatabaseList
        courses={rows.map(mapAdminCourseToTableCourse)}
        scheduleTimeLabel={(id) =>
          labels.has(id) ? formatAdminCourseScheduleTimeLabel(labels.get(id)!, LABELS) : undefined
        }
        instructors={[]}
        language="ru"
        t={(key) => key}
        lifecycle="active"
        onToggleVisibility={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onMove={vi.fn()}
      />
    );
  }

  it.each(['UTC', 'America/New_York'])(
    'card renders the real one-day interval (browser %s)',
    (browserTimeZone) => {
      process.env.TZ = browserTimeZone;
      renderList([ALMATY_SINGLE]);
      expect(screen.getByText('11 Декабря 2026 · 10:00–11:00')).toBeTruthy();
      expect(screen.queryByText(/09:00/)).toBeNull();
    }
  );

  it('card renders the group schedule for a varied multi-day course', () => {
    renderList([
      fullRow([
        ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', 1],
        ['2026-12-12T07:00:00.000Z', '2026-12-12T09:00:00.000Z', 2],
      ]),
    ]);
    expect(screen.getByText('11 - 12 Декабря 2026 · Групповое расписание')).toBeTruthy();
  });

  describe('live CoursesManager wiring (compact v2 list read model)', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      queryAdminIdentityReadModels.mockResolvedValue({
        scope: 'admin_instructor_list',
        items: [],
        hasMore: false,
      });
      queryAdminCourseEnrollmentReadModels.mockResolvedValue({ items: [], hasMore: false });
    });

    it('admin catalogue card shows the CourseDay interval from scheduleSummary', async () => {
      process.env.TZ = 'America/New_York';
      queryAdminCourseReadModels.mockImplementation(async (input: { scope: string }) =>
        input.scope === 'admin_course_list'
          ? { scope: 'admin_course_list', items: [ALMATY_SINGLE], hasMore: false }
          : { scope: input.scope, item: undefined }
      );
      render(
        <CoursesManager currentAccountId="account_card_timezone_01" onRequestConfirm={vi.fn()} />
      );
      expect(await screen.findByText(/11 Декабря 2026 · 10:00–11:00/)).toBeTruthy();
      expect(screen.queryByText(/09:00 - 13:00/)).toBeNull();
    });

    it('admin catalogue card shows the group schedule for a compact multi-day row', async () => {
      queryAdminCourseReadModels.mockImplementation(async (input: { scope: string }) =>
        input.scope === 'admin_course_list'
          ? {
              scope: 'admin_course_list',
              items: [
                compactRow(
                  '2026-12-11T05:00:00.000Z',
                  '2026-12-11T06:00:00.000Z',
                  '2026-12-13T05:00:00.000Z',
                  'Asia/Almaty',
                  3
                ),
              ],
              hasMore: false,
            }
          : { scope: input.scope, item: undefined }
      );
      render(
        <CoursesManager currentAccountId="account_card_timezone_01" onRequestConfirm={vi.fn()} />
      );
      expect(await screen.findByText(/11 - 13 Декабря 2026 · Групповое расписание/)).toBeTruthy();
    });
  });
});
