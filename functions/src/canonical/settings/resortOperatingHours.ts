import {
  CanonicalCommandError,
  isIntervalWithinResortOperatingHours,
  resolveResortOperatingHours,
  resolveSchoolTimeZone,
  SCHOOL_TIME_ZONE_CONFIG_PATH,
  type CommandEnvelope,
  type TimeInterval,
} from '@ski-academy/shared-domain';
import type { CanonicalAtomicTransactionSession } from '../transactions';

export function assertResortOperatingHoursFromConfig(
  envelope: CommandEnvelope,
  intervals: readonly TimeInterval[],
  config: { readonly operatingHours?: unknown; readonly timeZone?: unknown } | undefined
): void {
  const hours = resolveResortOperatingHours(config?.operatingHours);
  if (hours.kind === 'unconfigured' || intervals.length === 0) return;
  let timeZone: string;
  try {
    timeZone = resolveSchoolTimeZone(config);
  } catch {
    throw new CanonicalCommandError('unavailable', {
      correlationId: envelope.context.correlationId,
      details: { field: 'resortOperatingHours', reason: 'malformed' },
    });
  }
  if (
    hours.kind === 'invalid' ||
    intervals.some((interval) => !isIntervalWithinResortOperatingHours(hours, interval, timeZone))
  ) {
    throw new CanonicalCommandError(hours.kind === 'invalid' ? 'unavailable' : 'validation', {
      correlationId: envelope.context.correlationId,
      details: {
        field: 'resortOperatingHours',
        reason: hours.kind === 'invalid' ? 'malformed' : 'conflict',
      },
    });
  }
}

/** Read once inside the authoritative transaction, including retry attempts. */
export async function assertResortOperatingHours(
  session: CanonicalAtomicTransactionSession,
  envelope: CommandEnvelope,
  intervals: readonly TimeInterval[]
): Promise<void> {
  if (intervals.length === 0) return;
  const config = await session.tx.get({ path: SCHOOL_TIME_ZONE_CONFIG_PATH });
  session.plan.planRead({ path: SCHOOL_TIME_ZONE_CONFIG_PATH, category: 'aggregate' });
  assertResortOperatingHoursFromConfig(
    envelope,
    intervals,
    config.exists ? config.data : undefined
  );
}
