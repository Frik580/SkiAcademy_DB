import { SchoolTimeZoneNotice } from '../../../settings/SchoolTimeZoneNotice';
import React from 'react';
import { Sparkles, ShieldAlert } from 'lucide-react';
import { useBookingModal } from './useBookingModal';
import { BookingSelectors } from './BookingSelectors';
import { BookingOverlapWarnings } from './BookingOverlapWarnings';
import { BookingPriceAccordion } from './BookingPriceAccordion';
import { ParticipantPicker } from '../../../participants/components/ParticipantPicker';
import { BOOKING_NOTES_FIELD_CLASS } from './bookingAppleFieldStyles';
import { useCurrency } from '../../../../app/providers/CurrencyContext';
import { ActionButton } from '../../../../ui/ActionButton';
import { resolveInstructorHourlyRateKztForDisplay } from '../../../../domain/pricing';
import {
  isAuthenticatedBookingSubmitDisabled,
  resolveEffectiveParticipantIds,
  shouldShowParticipantPicker,
} from './authBookingState';

interface AuthBookingFormProps {
  workspace: ReturnType<typeof useBookingModal>;
}

export const AuthBookingForm: React.FC<AuthBookingFormProps> = ({ workspace }) => {
  const { formatPrice } = useCurrency();
  const {
    t,
    language,
    getDifficultyLabel,
    date,
    setDate,
    time,
    setTime,
    duration,
    setDuration,
    difficulty,
    setDifficulty,
    guestDiscipline: lessonDiscipline,
    setGuestDiscipline: setLessonDiscipline,
    notes,
    setNotes,
    isSubmitting,
    isLoadingBookings,
    occupancyLoadFailed,
    availableSlots,
    minBookingDateStr,
    isTimeSlotOccupied,
    overlappingBooking,
    overlappingCourse,
    totalCost,
    bookingWallet,
    additionalParticipantSurchargePerHourKzt,
    maxParticipantsPerLesson,
    pricingSettingsLoading,
    lessonSettingsUnavailable,
    participantSelectionExceedsMax,
    participantAccessPreventingSubmit,
    unavailableParticipantReasons,
    retryParticipantAccess,
    removeUnavailableParticipants,
    participantAccessHasError,
    managedParticipants,
    managedParticipantsLoading,
    managedParticipantsError,
    reloadManagedParticipants,
    selectedParticipantIds,
    toggleParticipant,
    targetInstructor,
    userProfile,
    handleSubmit,
  } = workspace;

  if (!targetInstructor) return null;

  const hourlyRateKzt = resolveInstructorHourlyRateKztForDisplay(targetInstructor);
  const totalFormatted = hourlyRateKzt === undefined ? '—' : formatPrice(totalCost);
  const hourlyRateLabel =
    hourlyRateKzt != null ? `${formatPrice(hourlyRateKzt)} / ${t('hr')}` : `— / ${t('hr')}`;

  const effectiveParticipantIds = resolveEffectiveParticipantIds(
    managedParticipants,
    selectedParticipantIds
  );
  const showParticipantPicker =
    Boolean(unavailableParticipantReasons && Object.keys(unavailableParticipantReasons).length) ||
    shouldShowParticipantPicker({
      participants: managedParticipants,
      loading: managedParticipantsLoading,
      error: managedParticipantsError,
    });
  const isSubmitDisabled =
    isAuthenticatedBookingSubmitDisabled({
      isSubmitting,
      isTimeSlotOccupied,
      instructorAvailable: targetInstructor.isAvailable,
      clientActive: userProfile?.isClientActive !== false,
      selectedParticipantCount: effectiveParticipantIds.length,
    }) ||
    !bookingWallet.canPay ||
    hourlyRateKzt === undefined ||
    pricingSettingsLoading ||
    lessonSettingsUnavailable ||
    participantSelectionExceedsMax ||
    participantAccessPreventingSubmit ||
    (lessonDiscipline !== 'ski' && lessonDiscipline !== 'snowboard');

  return (
    <form aria-busy={isSubmitting} onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      {workspace.submissionError && <p role="alert">{workspace.submissionError}</p>}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5 sm:py-5">
        <div className="space-y-1 type-caption text-[var(--ink-dim)]">
          {targetInstructor.specialty === 'both' ? (
            <label htmlFor="auth-lesson-discipline" className="block space-y-1">
              <span>{t('participantsDisciplineLabel')} *</span>
              <select
                id="auth-lesson-discipline"
                required
                aria-label={t('participantsDisciplineLabel')}
                value={lessonDiscipline}
                onChange={(e) => setLessonDiscipline(e.target.value as typeof lessonDiscipline)}
                className="ui-field-plain"
              >
                <option value="" disabled>
                  —
                </option>
                <option value="ski">{t('participantsDisciplineSki')}</option>
                <option value="snowboard">{t('participantsDisciplineSnowboard')}</option>
              </select>
            </label>
          ) : (
            <>
              <span>{t('participantsDisciplineLabel')}</span>
              <span className="block text-[var(--ink)]">
                {lessonDiscipline === 'ski' || lessonDiscipline === 'snowboard'
                  ? t(
                      lessonDiscipline === 'ski'
                        ? 'participantsDisciplineSki'
                        : 'participantsDisciplineSnowboard'
                    )
                  : '—'}
              </span>
            </>
          )}
        </div>
        <SchoolTimeZoneNotice
          timeZone={workspace.timezone}
          localDate={date}
          localTime={time}
          ready={workspace.schoolTimeZoneReady}
        />
        <BookingSelectors
          date={date}
          setDate={setDate}
          time={time}
          setTime={setTime}
          duration={duration}
          setDuration={setDuration}
          difficulty={difficulty}
          setDifficulty={setDifficulty}
          isLoadingBookings={isLoadingBookings}
          occupancyLoadFailed={occupancyLoadFailed}
          availableSlots={availableSlots}
          minBookingDateStr={minBookingDateStr}
          t={t}
          language={language}
          getDifficultyLabel={getDifficultyLabel}
          gapClass="gap-2.5"
        />

        <BookingOverlapWarnings
          isTimeSlotOccupied={isTimeSlotOccupied}
          overlappingBooking={overlappingBooking}
          overlappingCourse={overlappingCourse}
          targetInstructor={targetInstructor}
          t={t}
          language={language}
        />

        {showParticipantPicker && (
          <ParticipantPicker
            unavailableParticipantReasons={unavailableParticipantReasons}
            onRemoveUnavailableParticipants={removeUnavailableParticipants}
            hideDependentLabel
            participants={managedParticipants}
            selectedParticipantIds={selectedParticipantIds}
            onToggleParticipant={toggleParticipant}
            loading={managedParticipantsLoading}
            error={managedParticipantsError}
            onRetry={() => void reloadManagedParticipants()}
            maxParticipants={maxParticipantsPerLesson}
            t={t as (key: string) => string}
          />
        )}

        {participantAccessHasError && (
          <div role="alert" className="type-caption text-[var(--ink-dim)]">
            <p>{t('bookingParticipantAccessError')}</p>
            <button
              type="button"
              onClick={retryParticipantAccess}
              className="type-button text-[var(--accent)] hover:underline"
            >
              {t('retry')}
            </button>
          </div>
        )}
        <div className="space-y-1">
          <label className="flex items-center gap-1.5 type-caption text-[var(--ink-dim)]">
            {t('personalGoalsNotes')}
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t('personalGoalsPlaceholder')}
            rows={2}
            className={BOOKING_NOTES_FIELD_CLASS}
          />
        </div>
      </div>

      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--card-bg)]">
        <BookingPriceAccordion
          hourlyRateLabel={hourlyRateLabel}
          duration={duration}
          totalLabel={totalFormatted}
          t={t}
        />

        {pricingSettingsLoading && (
          <p role="status" className="px-4 pt-2 type-caption text-[var(--ink-dim)]">
            {t('loading')}
          </p>
        )}
        {!pricingSettingsLoading && lessonSettingsUnavailable && (
          <p className="px-4 pt-2 type-caption text-rose-600 dark:text-rose-400">
            {language === 'ru'
              ? 'Настройки урока не заданы; отправка недоступна.'
              : 'Lesson settings are not configured; submission is unavailable.'}
          </p>
        )}

        {participantSelectionExceedsMax && maxParticipantsPerLesson !== undefined && (
          <p className="px-4 pt-2 type-caption text-rose-600 dark:text-rose-400">
            {language === 'ru'
              ? `Выбрано слишком много участников. Максимум: ${maxParticipantsPerLesson}.`
              : `Too many participants selected. Maximum: ${maxParticipantsPerLesson}.`}
          </p>
        )}

        {effectiveParticipantIds.length > 1 && !lessonSettingsUnavailable && (
          <p className="px-4 pt-2 type-caption text-[var(--ink-dim)]">
            {`${language === 'ru' ? 'Доплата за дополнительного участника, ₸/час' : 'Additional participant surcharge, ₸/hour'}: ${formatPrice(additionalParticipantSurchargePerHourKzt ?? 0)}`}
          </p>
        )}

        <div className="space-y-2.5 px-4 pb-4 pt-3">
          <div role="status" className="space-y-1 type-caption text-[var(--ink-dim)]">
            <p>
              {t('bookingWalletBalance')}:{' '}
              {bookingWallet.balance === null ? '—' : formatPrice(bookingWallet.balance)}
            </p>
            <p>
              {t('bookingLessonCost')}: {totalFormatted}
            </p>
            {bookingWallet.status !== 'ready' && (
              <p>
                {t(
                  bookingWallet.status === 'loading'
                    ? 'bookingWalletLoading'
                    : 'bookingWalletUnavailable'
                )}
              </p>
            )}
            {bookingWallet.insufficient && (
              <p className="text-rose-600 dark:text-rose-400">{t('bookingInsufficientFunds')}</p>
            )}
          </div>
          {userProfile?.isClientActive === false && (
            <div className="flex items-center gap-2 type-caption font-medium text-rose-600 dark:text-rose-400">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>{t('bookingAccessRestricted')}</span>
            </div>
          )}

          <ActionButton
            type="submit"
            pending={isSubmitting}
            pendingLabel={t('submitting')}
            disabled={isSubmitDisabled}
            className="btn-primary w-full py-3"
          >
            {userProfile?.isClientActive === false ? (
              <>
                <ShieldAlert className="h-3.5 w-3.5" />
                {t('accessSuspended')}
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                {t('payConfirmLesson').replace('{amount}', totalFormatted)}
              </>
            )}
          </ActionButton>
        </div>
      </div>
    </form>
  );
};
