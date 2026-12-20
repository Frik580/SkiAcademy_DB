/* eslint-disable @typescript-eslint/no-explicit-any */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedParticipantOption } from '../../src/features/lesson-bookings/lessonBookingContracts';
import { AuthBookingForm } from '../../src/features/bookings/components/booking_modal/AuthBookingForm';
import { translations } from '../../src/lib/i18n/translations';
import { ParticipantPicker } from '../../src/features/participants/components/ParticipantPicker';
import type { useBookingModal } from '../../src/features/bookings/components/booking_modal/useBookingModal';

// This suite renders the form in isolation; the app supplies LanguageProvider in production.
vi.mock('../../src/features/settings/useSchoolTimeZoneTranslations', () => ({
  useSchoolTimeZoneTranslations: () => ({ language: 'en', t: (key: string) => key }),
}));

vi.mock('../../src/app/providers/CurrencyContext', () => ({
  useCurrency: () => ({ formatPrice: (price: number) => `${price}` }),
}));

vi.mock('../../src/features/bookings/components/booking_modal/BookingSelectors', () => ({
  BookingSelectors: () => <div data-testid="booking-selectors" />,
}));

vi.mock('../../src/features/bookings/components/booking_modal/BookingOverlapWarnings', () => ({
  BookingOverlapWarnings: () => null,
}));

vi.mock('../../src/features/bookings/components/booking_modal/BookingPriceAccordion', () => ({
  BookingPriceAccordion: ({
    hourlyRateLabel,
    totalLabel,
  }: {
    hourlyRateLabel: string;
    totalLabel: string;
  }) => (
    <div data-testid="booking-price">
      {hourlyRateLabel} · {totalLabel}
    </div>
  ),
}));

const selfOnly: ManagedParticipantOption = {
  participantId: 'participant_self',
  participantManagementId: 'management_self',
  displayName: 'Self Client',
  discipline: 'ski',
  skillLevel: 'beginner',
  age: { kind: 'age_years', years: 30 },
  authority: 'self',
  revision: 1,
};

const dependent: ManagedParticipantOption = {
  participantId: 'participant_dependent',
  participantManagementId: 'management_dependent',
  displayName: 'Dependent Child',
  discipline: 'ski',
  skillLevel: 'beginner',
  age: { kind: 'age_years', years: 8 },
  authority: 'parent_guardian',
  revision: 1,
};

function createWorkspace(
  overrides: Record<string, unknown> = {}
): ReturnType<typeof useBookingModal> {
  return {
    t: (key: string) => key,
    language: 'en',
    timezone: 'Asia/Almaty',
    schoolTimeZoneReady: true,
    getDifficultyLabel: (difficulty: string) => difficulty,
    date: '2026-03-01',
    setDate: vi.fn(),
    time: '08:00',
    setTime: vi.fn(),
    duration: 2,
    setDuration: vi.fn(),
    difficulty: 'beginner',
    setDifficulty: vi.fn(),
    guestDiscipline: 'ski',
    setGuestDiscipline: vi.fn(),
    notes: '',
    setNotes: vi.fn(),
    isSubmitting: false,
    isLoadingBookings: false,
    occupancyLoadFailed: false,
    availableSlots: ['08:00'],
    minBookingDateStr: '2026-03-01',
    isTimeSlotOccupied: false,
    overlappingBooking: null,
    overlappingCourse: null,
    totalCost: 20000,
    bookingWallet: { balance: 100000, status: 'ready', insufficient: false, canPay: true },
    additionalParticipantSurchargePerHourKzt: 6000,
    maxParticipantsPerLesson: 4,
    pricingSettingsLoading: false,
    lessonSettingsUnavailable: false,
    participantSelectionExceedsMax: false,
    managedParticipants: [selfOnly],
    managedParticipantsLoading: false,
    managedParticipantsError: undefined,
    reloadManagedParticipants: vi.fn(),
    selectedParticipantIds: [],
    toggleParticipant: vi.fn(),
    targetInstructor: {
      id: 'instructor_1',
      name: 'Coach',
      isAvailable: true,
      pricePerHourKZT: 10000,
    },
    userProfile: {
      uid: 'account_self',
      displayName: 'Self Client',
      isClientActive: true,
    },
    handleSubmit: vi.fn((event: Event) => event.preventDefault()),
    ...overrides,
  } as any;
}

describe('AuthBookingForm participant picker', () => {
  it('does not report missing lesson settings while they are loading', () => {
    const workspace = createWorkspace({
      lessonSettingsUnavailable: true,
      pricingSettingsLoading: true,
    });
    const view = render(<AuthBookingForm workspace={workspace} />);

    expect(screen.getByText('loading')).toHaveAttribute('role', 'status');
    expect(screen.queryByText(/Lesson settings are not configured/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/ })).toBeDisabled();

    view.rerender(<AuthBookingForm workspace={{ ...workspace, pricingSettingsLoading: false }} />);
    expect(screen.queryByText('loading')).not.toBeInTheDocument();
    expect(screen.getByText(/Lesson settings are not configured/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/ })).toBeDisabled();
  });

  it('requires an explicit lesson discipline for a dual-discipline instructor', () => {
    const setDiscipline = vi.fn();
    const workspace = createWorkspace({
      guestDiscipline: '',
      setGuestDiscipline: setDiscipline,
      targetInstructor: {
        id: 'instructor_1',
        name: 'Coach',
        specialty: 'both',
        isAvailable: true,
        pricePerHourKZT: 10000,
      },
    });
    const view = render(<AuthBookingForm workspace={workspace} />);
    expect(screen.getByText(/schoolLessonTime: Asia\/Almaty/)).toBeInTheDocument();
    const select = screen.getByRole('combobox', { name: 'participantsDisciplineLabel' });
    expect(screen.getByRole('button', { name: /payConfirmLesson/ })).toBeDisabled();
    fireEvent.change(select, { target: { value: 'snowboard' } });
    expect(setDiscipline).toHaveBeenCalledWith('snowboard');
    view.rerender(<AuthBookingForm workspace={{ ...workspace, guestDiscipline: 'snowboard' }} />);
    expect(screen.getByRole('button', { name: /payConfirmLesson/ })).toBeEnabled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hides the picker and enables submit for a sole participant without explicit selection', async () => {
    const handleSubmit = vi.fn((event: Event) => event.preventDefault());
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [selfOnly],
          selectedParticipantIds: [],
          handleSubmit,
        })}
      />
    );

    expect(screen.queryByText('Self Client')).not.toBeInTheDocument();
    expect(screen.queryByText('bookingParticipantsLabel')).not.toBeInTheDocument();
    const submit = screen.getByRole('button', { name: /payConfirmLesson/i });
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    expect(handleSubmit).toHaveBeenCalled();
  });

  it('shows the canonical KZT hourly rate when the legacy rate conflicts', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          targetInstructor: {
            id: 'instructor_conflicting_rates',
            name: 'Coach',
            isAvailable: true,
            pricePerHour: 60,
            pricePerHourKZT: 30_000,
          },
          totalCost: 30_000,
          duration: 1,
        })}
      />
    );

    expect(screen.getByTestId('booking-price')).toHaveTextContent('30000 / hr');
    expect(screen.getByTestId('booking-price')).not.toHaveTextContent('$60');
  });

  it('shows no price and blocks submit when only the legacy rate exists', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          targetInstructor: {
            id: 'instructor_legacy_only',
            name: 'Legacy Coach',
            isAvailable: true,
            pricePerHour: 60,
          },
          totalCost: 0,
          duration: 1,
        })}
      />
    );

    expect(screen.getByTestId('booking-price')).toHaveTextContent('— / hr · —');
    expect(screen.getByRole('button', { name: /payConfirmLesson/i })).toBeDisabled();
  });

  it('shows the picker and requires an explicit choice when two participants exist', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [selfOnly, dependent],
          selectedParticipantIds: [],
        })}
      />
    );

    expect(screen.getByText('bookingParticipantsLabel')).toBeInTheDocument();
    expect(screen.getByText('Self Client')).toBeInTheDocument();
    expect(screen.getByText('Dependent Child')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/i })).toBeDisabled();
  });

  it('enables submit once a participant is chosen among multiple options', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [selfOnly, dependent],
          selectedParticipantIds: ['participant_dependent'],
        })}
      />
    );

    expect(screen.getByText('bookingParticipantsLabel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/i })).toBeEnabled();
  });

  it('shows a clear validation and blocks submit when cached selection exceeds current max', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [selfOnly, dependent],
          selectedParticipantIds: ['participant_self', 'participant_dependent'],
          maxParticipantsPerLesson: 1,
          participantSelectionExceedsMax: true,
        })}
      />
    );

    expect(screen.getByText('Too many participants selected. Maximum: 1.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/i })).toBeDisabled();
  });

  it('blocks submit during empty loading without showing an empty picker list', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [],
          selectedParticipantIds: [],
          managedParticipantsLoading: true,
        })}
      />
    );

    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(screen.queryByText('participantsNoneAvailable')).not.toBeInTheDocument();
    expect(screen.queryByText('bookingParticipantsLabel')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/i })).toBeDisabled();
  });

  it('blocks submit when the read model is empty without an empty-user picker', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [],
          selectedParticipantIds: [],
        })}
      />
    );

    expect(screen.queryByText('participantsNoneAvailable')).not.toBeInTheDocument();
    expect(screen.queryByText('bookingParticipantsLabel')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /payConfirmLesson/i })).toBeDisabled();
  });

  it('shows the shared pending ActionButton state while a booking command is in flight', () => {
    render(
      <AuthBookingForm
        workspace={createWorkspace({
          managedParticipants: [selfOnly],
          selectedParticipantIds: ['participant_self'],
          isSubmitting: true,
        })}
      />
    );

    const submit = screen.getByRole('button', { name: 'submitting' });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText(/payConfirmLesson/i)).not.toBeInTheDocument();
    expect(submit.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('booking wallet presentation', () => {
  it.each(['ru', 'en'] as const)(
    'localizes wallet feedback and hides only the booking dependent label (%s)',
    (language) => {
      const t = (key: string) => translations[language][key as keyof typeof translations.en];
      const workspace = createWorkspace({
        language,
        t,
        managedParticipants: [selfOnly, dependent],
        selectedParticipantIds: [selfOnly.participantId, dependent.participantId],
        bookingWallet: { balance: 0, status: 'ready', insufficient: true, canPay: false },
      });
      const view = render(<AuthBookingForm workspace={workspace} />);
      expect(screen.getByText(t('bookingInsufficientFunds'))).toBeInTheDocument();
      expect(screen.getByText(`${t('bookingWalletBalance')}: 0`)).toBeInTheDocument();
      expect(screen.getByText(`${t('bookingLessonCost')}: 20000`)).toBeInTheDocument();
      expect(screen.queryByText(t('participantAuthorityDependent'))).not.toBeInTheDocument();
      expect(
        screen.queryByText('Payment is confirmed server-side when you submit.')
      ).not.toBeInTheDocument();
      expect(view.container.querySelector('button[type="submit"]')).toBeDisabled();
      view.unmount();
      render(
        <ParticipantPicker
          participants={[selfOnly, dependent]}
          selectedParticipantIds={[]}
          onToggleParticipant={vi.fn()}
          loading={false}
          maxParticipants={4}
          t={t}
        />
      );
      expect(screen.getByText(t('participantAuthorityDependent'))).toBeInTheDocument();
    }
  );

  it.each(['loading', 'unavailable'] as const)(
    'blocks payment with neutral %s feedback',
    (status) => {
      render(
        <AuthBookingForm
          workspace={createWorkspace({
            bookingWallet: { balance: null, status, insufficient: false, canPay: false },
          })}
        />
      );
      expect(
        screen.getByText(status === 'loading' ? 'bookingWalletLoading' : 'bookingWalletUnavailable')
      ).toBeInTheDocument();
      expect(screen.queryByText('bookingInsufficientFunds')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /payConfirmLesson/ })).toBeDisabled();
    }
  );
});
