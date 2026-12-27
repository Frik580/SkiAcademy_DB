import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourseEnrollmentCabinetItem } from '../../src/features/course-enrollments';
import type { ManagedParticipantOption } from '../../src/features/lesson-bookings';

interface CabinetCourseCallbacks {
  readonly onCourseWithdraw: (enrollmentId: string) => Promise<void>;
  readonly onCourseRequestCancellation: (enrollmentId: string) => Promise<void>;
}

const mocks = vi.hoisted(() => ({
  cabinet: undefined as unknown,
  execute: vi.fn(),
  addNotification: vi.fn(),
}));

vi.mock('../../src/features/profile/cabinet', () => ({
  PersonalCabinet: (props: unknown) => {
    mocks.cabinet = props;
    return null;
  },
}));
vi.mock('../../src/app/providers/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'ru' }),
}));
vi.mock('../../src/features/notifications', () => ({
  useNotifications: () => ({ addNotification: mocks.addNotification }),
}));
vi.mock('../../src/lib/canonical/canonicalCommandClient', () => ({
  executeAuthenticatedCanonicalCommand: mocks.execute,
  executeGuestCanonicalCommand: vi.fn(),
  previewAuthenticatedCommandIdentity: () => ({ commandKey: 'command_fixture_01' }),
}));
vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryCourseEnrollmentReadModels: vi.fn().mockResolvedValue({
    scope: 'account_hot',
    items: [],
    hasMore: false,
  }),
  queryCourseCatalogReadModels: vi.fn().mockResolvedValue({
    scope: 'product',
    items: [],
    page: { scopeKey: 'live', next: null, revisions: [null, null] },
  }),
}));

import { CabinetRouteContainer } from '../../src/app/routes/CabinetRouteContainer';
import { useCourseEnrollmentStore } from '../../src/features/course-enrollments/courseEnrollmentStore';
import { useManagedParticipantsStore } from '../../src/features/lesson-bookings/managedParticipantsStore';
import { useProfileStore } from '../../src/features/profile/profileStore';

const ACCOUNT_ID = 'account_parent_01';
const ENROLLMENT_ID = 'enrollment_fixture_01';
const SELF_ID = 'participant_self_01';
const CHILD_ID = 'participant_child_01';

const participant = (
  participantId: string,
  authority: ManagedParticipantOption['authority']
): ManagedParticipantOption => ({
  participantId,
  participantManagementId: `management_${participantId}`,
  displayName: participantId,
  discipline: 'ski',
  skillLevel: 'beginner',
  age: { kind: 'age_years', years: 12 },
  authority,
  revision: 1,
});

function loadParticipants(accountId = ACCOUNT_ID) {
  const scope = { accountId, authGeneration: 0 };
  const store = useManagedParticipantsStore.getState();
  store.beginLoad(scope);
  store.replaceParticipants({
    ...scope,
    participants: [participant(SELF_ID, 'self'), participant(CHILD_ID, 'parent_guardian')],
  });
}

function openCabinet(
  participantId: string,
  authorizedActions: CourseEnrollmentCabinetItem['authorizedActions']
): CabinetCourseCallbacks {
  const enrollment = {
    enrollmentId: ENROLLMENT_ID,
    revision: 3,
    courseId: 'course_fixture_01',
    participantId,
    participantName: participantId,
    lifecycleStatus: authorizedActions.canWithdraw ? 'pending_cancellation' : 'confirmed',
    courseTitle: 'Carving Essentials',
    courseSchedule: { courseDays: [] },
    scheduleStartDate: '2027-01-01',
    scheduleEndDate: '2027-01-03',
    bookingOrigin: 'account',
    authorizedActions,
    updatedAtSeconds: 1,
  } as unknown as CourseEnrollmentCabinetItem;
  useCourseEnrollmentStore.getState().setItems(new Map([[ENROLLMENT_ID, enrollment]]));
  render(
    <MemoryRouter>
      <CabinetRouteContainer
        resortData={{ presentation: {}, isFahrenheit: false } as never}
        setIsFahrenheit={vi.fn()}
        onRefreshResortStats={vi.fn()}
        onSignOut={vi.fn()}
      />
    </MemoryRouter>
  );
  return mocks.cabinet as CabinetCourseCallbacks;
}

describe('cabinet course cancellation capability', () => {
  beforeEach(() => {
    mocks.cabinet = undefined;
    mocks.addNotification.mockReset();
    mocks.execute.mockReset().mockResolvedValue({
      status: 'success',
      payload: { lifecycleStatus: 'cancelled' },
    });
    useCourseEnrollmentStore.getState().reset();
    useManagedParticipantsStore.getState().reset();
    useProfileStore.setState({ userProfile: { uid: ACCOUNT_ID } as never });
  });

  afterEach(() => {
    cleanup();
    useProfileStore.setState({ userProfile: null });
  });

  const cases = [
    { who: 'self', participantId: SELF_ID, capability: 'account_owner' },
    { who: 'a dependent child', participantId: CHILD_ID, capability: 'parent_guardian' },
  ] as const;

  it.each(cases)('requests cancellation for $who as $capability', async (testCase) => {
    loadParticipants();
    const cabinet = openCabinet(testCase.participantId, {
      canWithdraw: false,
      canRequestCancellation: true,
    });
    await act(() => cabinet.onCourseRequestCancellation(ENROLLMENT_ID));

    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
      ACCOUNT_ID,
      expect.objectContaining({
        kind: 'request_course_enrollment_cancellation',
        intent: { courseEnrollmentId: ENROLLMENT_ID },
        expectedRevision: 3,
        exercisedCapability: testCase.capability,
      })
    );
    expect(mocks.addNotification).toHaveBeenCalledWith(
      'success',
      'courseCancelledImmediate',
      'courseCancelledImmediateDesc'
    );
  });

  it.each(cases)('withdraws the request for $who as $capability', async (testCase) => {
    loadParticipants();
    const cabinet = openCabinet(testCase.participantId, {
      canWithdraw: true,
      canRequestCancellation: false,
    });
    await act(() => cabinet.onCourseWithdraw(ENROLLMENT_ID));

    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
      ACCOUNT_ID,
      expect.objectContaining({
        kind: 'withdraw_course_enrollment',
        intent: { courseEnrollmentId: ENROLLMENT_ID },
        expectedRevision: 3,
        exercisedCapability: testCase.capability,
      })
    );
    expect(mocks.addNotification).toHaveBeenCalledWith(
      'success',
      'courseCancellationWithdrawn',
      'courseCancellationWithdrawnDesc'
    );
  });

  it('ignores participant relations that belong to another account', async () => {
    loadParticipants('account_other_01');
    const cabinet = openCabinet(CHILD_ID, { canWithdraw: false, canRequestCancellation: true });
    await act(() => cabinet.onCourseRequestCancellation(ENROLLMENT_ID));

    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
      ACCOUNT_ID,
      expect.objectContaining({ exercisedCapability: 'account_owner' })
    );
  });
});
