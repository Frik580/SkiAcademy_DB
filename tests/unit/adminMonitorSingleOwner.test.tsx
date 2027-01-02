import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryLessonBookingReadModelsMock = vi.fn();
const queryAdminCourseEnrollmentReadModelsMock = vi.fn();

vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryLessonBookingReadModels: (...args: unknown[]) => queryLessonBookingReadModelsMock(...args),
  queryAdminCourseEnrollmentReadModels: (...args: unknown[]) =>
    queryAdminCourseEnrollmentReadModelsMock(...args),
}));

vi.mock('../../src/features/admin/lesson-bookings/adminLessonBookingsRevisionCoordinator', () => ({
  registerAdminLessonBookingsRevisionListener: () => () => {},
  registerAdminLessonBookingsRevisionFromCommand: vi.fn(),
  resetAdminLessonBookingsRevisionCoordinatorForTests: vi.fn(),
}));

vi.mock('../../src/features/admin/courses/adminCoursesRevisionCoordinator', () => ({
  registerAdminCoursesRevisionListener: () => () => {},
  registerAdminCoursesRevisionFromCommand: vi.fn(),
  resetAdminCoursesRevisionCoordinatorForTests: vi.fn(),
}));

vi.mock('../../src/features/admin/components/finance/useAdminFinanceReadModels', () => ({
  useAdminFinancialOverviewReadModel: () => ({
    item: undefined,
    loading: false,
    error: undefined,
  }),
}));

vi.mock('../../src/features/admin/components/finance/FinancialOverview', () => ({
  FinancialOverview: () => <div data-testid="financial-overview" />,
}));

vi.mock('../../src/features/admin/operations/AdminOperationalMetrics', () => ({
  AdminOperationalMetrics: (props: { completedBookings: number; noShowBookings: number }) => (
    <div data-testid="operational-metrics">
      {props.completedBookings}/{props.noShowBookings}
    </div>
  ),
}));

vi.mock('../../src/features/admin/components/bookings/BookingsLog', () => ({
  BookingsLog: () => <div data-testid="bookings-log" />,
}));

import {
  AdminMonitorReadModelsProvider,
  useSharedAdminMonitorReadModels,
} from '../../src/features/admin/operations/AdminMonitorReadModelsContext';
import { AdminOperationalMetricsHost } from '../../src/features/admin/operations/AdminOperationalMetricsHost';
import { AdminActiveBookingMonitor } from '../../src/features/admin/operations/AdminActiveBookingMonitor';

function lessonResult(scope: string) {
  return {
    scope,
    items: [],
    hasMore: false,
    ...(scope === 'admin_outcome_totals' ? { outcomeTotals: { completed: 3001, noShow: 4 } } : {}),
  };
}

function emptyEnrollmentResult(
  scope: 'admin_course_roster' | 'admin_pending_guest' | 'admin_history'
) {
  return { scope, items: [], hasMore: false };
}

function RefreshProbe({ onReady }: { onReady: (refreshAll: () => Promise<void>) => void }) {
  const { refreshAll } = useSharedAdminMonitorReadModels();
  React.useEffect(() => {
    onReady(refreshAll);
  }, [onReady, refreshAll]);
  return null;
}

describe('Admin monitor single owner', () => {
  beforeEach(() => {
    queryLessonBookingReadModelsMock.mockReset();
    queryAdminCourseEnrollmentReadModelsMock.mockReset();
    queryLessonBookingReadModelsMock.mockImplementation(async (input: { scope: string }) =>
      lessonResult(input.scope)
    );
    queryAdminCourseEnrollmentReadModelsMock.mockImplementation(async (input: { scope: string }) =>
      emptyEnrollmentResult(
        input.scope as 'admin_course_roster' | 'admin_pending_guest' | 'admin_history'
      )
    );
  });

  it('invokes each monitor scope once when Operations metrics and monitor both mount', async () => {
    render(
      <MemoryRouter>
        <AdminMonitorReadModelsProvider>
          <AdminOperationalMetricsHost instructorsCount={3} />
          <AdminActiveBookingMonitor usersList={[]} />
        </AdminMonitorReadModelsProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(queryLessonBookingReadModelsMock).toHaveBeenCalled();
      expect(queryAdminCourseEnrollmentReadModelsMock).toHaveBeenCalled();
    });

    const lessonScopes = queryLessonBookingReadModelsMock.mock.calls.map(
      (call) => (call[0] as { scope: string }).scope
    );
    const enrollmentScopes = queryAdminCourseEnrollmentReadModelsMock.mock.calls.map(
      (call) => (call[0] as { scope: string }).scope
    );

    expect(lessonScopes.sort()).toEqual(['admin_hot', 'admin_outcome_totals']);
    // The enrollment history is not requested: no Operations screen shows it.
    expect(enrollmentScopes.sort()).toEqual(['admin_course_roster', 'admin_pending_guest']);
    expect(queryLessonBookingReadModelsMock).toHaveBeenCalledTimes(2);
    expect(queryAdminCourseEnrollmentReadModelsMock).toHaveBeenCalledTimes(2);
    expect(
      queryLessonBookingReadModelsMock.mock.calls.length +
        queryAdminCourseEnrollmentReadModelsMock.mock.calls.length
    ).toBe(4);
  });

  it('shared refresh issues one new monitor set, not two', async () => {
    let refreshAll: (() => Promise<void>) | undefined;
    render(
      <MemoryRouter>
        <AdminMonitorReadModelsProvider>
          <AdminOperationalMetricsHost instructorsCount={1} />
          <AdminActiveBookingMonitor usersList={[]} />
          <RefreshProbe
            onReady={(fn) => {
              refreshAll = fn;
            }}
          />
        </AdminMonitorReadModelsProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(
        queryLessonBookingReadModelsMock.mock.calls.length +
          queryAdminCourseEnrollmentReadModelsMock.mock.calls.length
      ).toBe(4);
      expect(refreshAll).toBeTypeOf('function');
    });

    queryLessonBookingReadModelsMock.mockClear();
    queryAdminCourseEnrollmentReadModelsMock.mockClear();

    await act(async () => {
      await refreshAll?.();
    });

    await waitFor(() => {
      expect(queryLessonBookingReadModelsMock).toHaveBeenCalledTimes(2);
      expect(queryAdminCourseEnrollmentReadModelsMock).toHaveBeenCalledTimes(2);
    });
  });

  it('shows the server totals and keeps them when a later refresh fails', async () => {
    let refreshAll: (() => Promise<void>) | undefined;
    const { getByTestId } = render(
      <MemoryRouter>
        <AdminMonitorReadModelsProvider>
          <AdminOperationalMetricsHost instructorsCount={1} />
          <RefreshProbe
            onReady={(fn) => {
              refreshAll = fn;
            }}
          />
        </AdminMonitorReadModelsProvider>
      </MemoryRouter>
    );
    await waitFor(() => expect(getByTestId('operational-metrics').textContent).toBe('3001/4'));

    queryLessonBookingReadModelsMock.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await refreshAll?.();
    });
    expect(getByTestId('operational-metrics').textContent).toBe('3001/4');
  });

  it('ignores an older answer that arrives after a newer one', async () => {
    let refreshAll: (() => Promise<void>) | undefined;
    const answers: Array<(completed: number) => void> = [];
    queryLessonBookingReadModelsMock.mockImplementation(({ scope }: { scope: string }) =>
      scope === 'admin_outcome_totals'
        ? new Promise((resolve) =>
            answers.push((completed) =>
              resolve({ ...lessonResult(scope), outcomeTotals: { completed, noShow: 0 } })
            )
          )
        : Promise.resolve(lessonResult(scope))
    );
    const { getByTestId } = render(
      <MemoryRouter>
        <AdminMonitorReadModelsProvider>
          <AdminOperationalMetricsHost instructorsCount={1} />
          <RefreshProbe
            onReady={(fn) => {
              refreshAll = fn;
            }}
          />
        </AdminMonitorReadModelsProvider>
      </MemoryRouter>
    );
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(getByTestId('operational-metrics').textContent).toBe('0/0');
    await act(async () => {
      const refreshed = refreshAll?.();
      answers[1]!(8);
      await refreshed;
      answers[0]!(7);
    });
    expect(getByTestId('operational-metrics').textContent).toBe('8/0');
  });
});
