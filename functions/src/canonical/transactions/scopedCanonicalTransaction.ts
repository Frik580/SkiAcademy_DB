import {
  CanonicalCommandError,
  PersistedCanonicalScopeError,
  assertLiveCanonicalScope,
  canonicalScopeFields,
  type CanonicalExecutionScope,
} from '@ski-academy/shared-domain';
import type {
  CanonicalAtomicTransactionSession,
  CanonicalTransactionCollectionQuery,
  CanonicalTransactionDocumentRef,
  CanonicalTransactionOperations,
} from './index';

const SCOPE_STAMPED_COLLECTIONS = new Set([
  'participants',
  'instructors',
  'bookings',
  'booking_proposals',
  'booking_change_requests',
  'attendance',
  'course_enrollments',
  'courses',
  'course_catalog_content',
  'course_chat_access',
  'resource_claims',
  'resource_claim_guards',
  'active_course_enrollment_guards',
  'guest_reservation_admission',
  'command_idempotency',
  'domain_outbox',
  'activity_logs',
  'admin_issues',
  'administrative_availability_blocks',
  'wallets',
  'payments',
  'monetary_events',
  'provider_event_receipts',
  'payment_requests',
  'bank_receipt_guards',
  'participant_progress',
  'participant_progress_events',
  'participant_achievements',
  'participant_lesson_feedback',
  'instructor_reviews',
  'instructor_rating_summaries',
]);

function transactionCollection(path: string): string {
  const segments = path.replace(/^\//, '').split('/');
  if (segments[0] === 'users' && segments[2] === 'wallet' && segments[3] === 'state') {
    return 'wallets';
  }
  return segments[0] ?? '';
}

function isScopeStamped(path: string): boolean {
  return SCOPE_STAMPED_COLLECTIONS.has(transactionCollection(path));
}

function scopeError(
  correlationId: CanonicalAtomicTransactionSession['correlationId'],
  error: PersistedCanonicalScopeError
): CanonicalCommandError {
  return new CanonicalCommandError('cross_scope_forbidden', {
    correlationId,
    details: {
      reason: error.code === 'MALFORMED_PERSISTED_SCOPE' ? 'malformed' : 'conflict',
    },
  });
}

export function scopeCanonicalTransactionSession(
  base: CanonicalAtomicTransactionSession,
  scope: CanonicalExecutionScope
): CanonicalAtomicTransactionSession {
  const compatiblePaths = new Set<string>();

  const assertCompatible = (path: string, data: Record<string, unknown>): void => {
    try {
      assertLiveCanonicalScope(data);
      compatiblePaths.add(path);
    } catch (error) {
      if (error instanceof PersistedCanonicalScopeError) {
        throw scopeError(base.correlationId, error);
      }
      throw error;
    }
  };

  const stamp = (path: string, data: Record<string, unknown>): Record<string, unknown> => {
    if (!isScopeStamped(path)) {
      return data;
    }
    if (data.dataScope !== undefined || data.testSessionId !== undefined) {
      assertCompatible(path, data);
    }
    // Remove any incoming testSessionId before stamping. LIVE scope fields do not
    // include one, so a leftover id would persist a malformed live document.
    const withoutSessionId: Record<string, unknown> = { ...data };
    delete withoutSessionId.testSessionId;
    return { ...withoutSessionId, ...canonicalScopeFields(scope) };
  };

  const tx: CanonicalTransactionOperations = {
    get phase() {
      return base.tx.phase;
    },
    async get(ref: CanonicalTransactionDocumentRef) {
      const result = await base.tx.get(ref);
      if (result.exists && result.data && isScopeStamped(ref.path)) {
        assertCompatible(ref.path, result.data);
      } else if (!result.exists) {
        compatiblePaths.add(ref.path);
      }
      return result;
    },
    async query(input: CanonicalTransactionCollectionQuery) {
      const results = await base.tx.query(input);
      for (const result of results) {
        if (result.data && isScopeStamped(result.path)) {
          assertCompatible(result.path, result.data);
        }
      }
      return results;
    },
    create(ref, data) {
      base.tx.create(ref, stamp(ref.path, data));
    },
    update(ref, data) {
      if (isScopeStamped(ref.path) && !compatiblePaths.has(ref.path)) {
        throw new CanonicalCommandError('cross_scope_forbidden', {
          correlationId: base.correlationId,
          details: { reason: 'conflict' },
        });
      }
      base.tx.update(ref, stamp(ref.path, data));
    },
    delete(ref) {
      if (isScopeStamped(ref.path) && !compatiblePaths.has(ref.path)) {
        throw new CanonicalCommandError('cross_scope_forbidden', {
          correlationId: base.correlationId,
          details: { reason: 'conflict' },
        });
      }
      base.tx.delete(ref);
    },
  };

  return {
    correlationId: base.correlationId,
    scope,
    plan: base.plan,
    tx,
    assertWithinBudget: () => base.assertWithinBudget(),
    transitionToWrites: () => base.transitionToWrites(),
  };
}
