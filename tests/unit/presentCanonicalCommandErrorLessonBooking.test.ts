import { translations } from '../../src/lib/i18n/translations';
import { describe, expect, it } from 'vitest';
import { CanonicalCommandClientError } from '../../src/lib/canonical/mapCanonicalCommandError';
import {
  presentCanonicalCommandError,
  presentCanonicalCommandErrorWithContext,
} from '../../src/features/lesson-bookings/presentCanonicalCommandError';

describe('presentCanonicalCommandError (lesson-bookings)', () => {
  it('marks stale_version as shouldRefresh without stack traces', () => {
    const presented = presentCanonicalCommandError(
      new CanonicalCommandClientError('stale_version', {
        correlationId: 'correlation_stale',
        currentRevision: 4,
      })
    );
    expect(presented.code).toBe('stale_version');
    expect(presented.shouldRefresh).toBe(true);
    expect(presented.correlationId).toBe('correlation_stale');
    expect(presented.message).not.toContain('stack');
  });

  it('maps insufficient_funds through translation context', () => {
    const presented = presentCanonicalCommandErrorWithContext(
      new CanonicalCommandClientError('insufficient_funds', {
        correlationId: 'correlation_funds',
      }),
      { t: (key: string) => `translated:${key}` }
    );
    expect(presented.message).toBe('translated:insufficientFunds');
  });

  it('presents a localized guest reservation limit without internal key details', () => {
    const presented = presentCanonicalCommandErrorWithContext(
      new CanonicalCommandClientError('guest_reservation_limit', {
        correlationId: 'correlation_guest_limit',
      }),
      { t: (key: string) => `translated:${key}` }
    );
    expect(presented.message).toBe('translated:guestReservationLimit');
    expect(presented.shouldRefresh).toBe(false);
  });

  it('explains that a course ran out of seats and nothing was charged', () => {
    const present = (resourceKind: 'course' | 'instructor') =>
      presentCanonicalCommandErrorWithContext(
        new CanonicalCommandClientError('unavailable', {
          correlationId: 'correlation_seats',
          details: { resourceKind, reason: 'conflict' },
        }),
        { t: (key: string) => `translated:${key}` }
      ).message;
    expect(present('course')).toBe('translated:courseSeatsTaken');
    expect(present('instructor')).not.toContain('courseSeatsTaken');
    expect(translations.ru.courseSeatsTaken).toContain('Деньги не списаны');
  });

  it('marks schedule conflicts as shouldRefresh for availability refetch', () => {
    const presented = presentCanonicalCommandError(
      new CanonicalCommandClientError('instructor_conflict', {
        correlationId: 'correlation_conflict',
      })
    );
    expect(presented.shouldRefresh).toBe(true);
  });

  it.each(['ru', 'en'] as const)('localizes blocked_relationship in %s', (language) => {
    const presented = presentCanonicalCommandErrorWithContext(
      new CanonicalCommandClientError('blocked_relationship', {
        correlationId: 'correlation_blocked',
      }),
      { t: (key) => translations[language][key as keyof typeof translations.en] as string }
    );
    expect(presented.message).toBe(translations[language].bookingParticipantInstructorBlocked);
    expect(presented.message).not.toContain('PERMISSION_DENIED');
  });

  it('handles canonical error codes without leaking internals', () => {
    const codes = [
      'concurrent_modification',
      'idempotency_conflict',
      'payment_required',
      'participant_conflict',
      'instructor_conflict',
      'resource_conflict',
      'forbidden',
      'unauthorized',
      'expired',
      'blocked_relationship',
      'internal',
    ] as const;
    for (const code of codes) {
      const presented = presentCanonicalCommandError(
        new CanonicalCommandClientError(code, { correlationId: `correlation_${code}` })
      );
      expect(presented.code).toBe(code);
      expect(presented.message.length).toBeGreaterThan(0);
      expect(presented.message).not.toContain('Firebase');
    }
  });
});
