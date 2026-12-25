import React from 'react';
import { Banknote } from 'lucide-react';
import type { AdminFinancialOverviewPeriod } from '@ski-academy/shared-domain';
import { useLanguage } from '../../../../app/providers/LanguageContext';
import { formatCanonicalKztForDisplay } from '../../operations/adminFinancialOverview';
import type { AdminFinanceReadErrorCode } from './useAdminFinanceReadModels';

interface FinancialOverviewProps {
  netSettledKzt?: number;
  settledRevenueKzt?: number;
  refundedKzt?: number;
  period: AdminFinancialOverviewPeriod;
  onPeriodChange: (period: AdminFinancialOverviewPeriod) => void;
  revenueLoading?: boolean;
  revenueError?: AdminFinanceReadErrorCode;
  revenueTruncated?: boolean;
  onOpenPeriodMovement?: () => void;
}

/**
 * Finance-tab revenue overview. Owns period selector + monetary_events-backed totals.
 * Booking counters live on Operations; currency chrome is global AdminDisplayChrome.
 */
export const FinancialOverview: React.FC<FinancialOverviewProps> = ({
  netSettledKzt,
  settledRevenueKzt,
  refundedKzt,
  period,
  onPeriodChange,
  revenueLoading = false,
  revenueError,
  revenueTruncated = false,
  onOpenPeriodMovement,
}) => {
  const { t } = useLanguage();

  const revenueReady =
    !revenueLoading && !revenueError && !revenueTruncated && netSettledKzt !== undefined;
  const revenueLabel = revenueLoading
    ? '…'
    : revenueError
      ? t('adminFinanceOverviewLoadFailed')
      : revenueTruncated
        ? '—'
        : formatCanonicalKztForDisplay(netSettledKzt ?? 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
        <h3 className="type-card-title uppercase text-[var(--ink-dim)]">
          {t('financialOverview') || 'Финансовый обзор'}
        </h3>
        <div className="flex flex-wrap items-center gap-1">
          {(['day', 'week', 'month'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => onPeriodChange(value)}
              className={`px-2 py-1 type-button uppercase border ${
                period === value
                  ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                  : 'border-[var(--border)] text-[var(--ink)] hover:border-[var(--ink)]'
              }`}
            >
              {value === 'day'
                ? t('adminFinancePeriodDay')
                : value === 'week'
                  ? t('adminFinancePeriodWeek')
                  : t('adminFinancePeriodMonth')}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4">
        <div className="bg-transparent border border-[var(--border)] p-5 rounded-none flex items-center justify-between transition-colors duration-300">
          <div className="space-y-1.5">
            <span className="type-caption text-[var(--ink-dim)] uppercase block">
              {t('totalRevenue')}
            </span>
            <span
              className={`type-metric ${
                revenueError ? 'text-[var(--ink-dim)]' : 'text-[var(--ink)]'
              }`}
            >
              {revenueLabel}
            </span>
            {!revenueTruncated ? (
              // While loading and after a failure, the line only keeps its place.
              <span
                className={`type-caption text-[var(--ink-dim)] block ${revenueReady ? '' : 'invisible'}`}
                aria-hidden={!revenueReady}
              >
                {t('adminFinanceOverviewSettled')}:{' '}
                {formatCanonicalKztForDisplay(settledRevenueKzt ?? 0)}
                {' · '}
                {t('adminFinanceOverviewRefunded')}:{' '}
                {formatCanonicalKztForDisplay(refundedKzt ?? 0)}
              </span>
            ) : null}
            {revenueTruncated ? (
              <span className="type-caption text-amber-600 dark:text-amber-400 block">
                {t('adminFinanceOverviewTruncated')}
              </span>
            ) : null}
            {onOpenPeriodMovement ? (
              <button
                type="button"
                onClick={onOpenPeriodMovement}
                className="type-button uppercase text-[var(--ink)] underline underline-offset-2"
              >
                {t('adminFinanceOverviewOpenMovement')}
              </button>
            ) : null}
          </div>
          <div className="w-10 h-10 border border-[var(--border)] rounded-none flex items-center justify-center text-[var(--ink)] bg-black/5 dark:bg-white/5">
            <Banknote className="w-5 h-5" />
          </div>
        </div>
      </div>
    </div>
  );
};
