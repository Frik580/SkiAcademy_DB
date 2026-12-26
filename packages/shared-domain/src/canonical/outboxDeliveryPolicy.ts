import type { DomainOutboxObligation } from './auditOutbox';
import { assertLiveCanonicalScope, PersistedCanonicalScopeError } from './canonicalScope';

/** Stored on a TEST obligation restored from an old backup. */
export const TEST_OUTBOX_SUPPRESSION_REASON = 'TEST_SESSIONS_RETIRED' as const;

export type OutboxDeliveryPolicyErrorCode = 'SUPPRESSED' | 'FORBIDDEN' | 'UNKNOWN_SCOPE';

export class OutboxDeliveryPolicyError extends Error {
  constructor(readonly code: OutboxDeliveryPolicyErrorCode) {
    super(code);
    this.name = 'OutboxDeliveryPolicyError';
  }
}

/** Workers must call this before any delivery. Only LIVE obligations are delivered. */
export function assertOutboxDeliveryMayProceed(obligation: DomainOutboxObligation): void {
  if (obligation.delivery.status === 'suppressed') {
    throw new OutboxDeliveryPolicyError('SUPPRESSED');
  }
  if (obligation.delivery.status === 'delivered' || obligation.delivery.status === 'dead_letter') {
    throw new OutboxDeliveryPolicyError('FORBIDDEN');
  }
  try {
    assertLiveCanonicalScope(obligation);
  } catch (error) {
    throw new OutboxDeliveryPolicyError(
      error instanceof PersistedCanonicalScopeError && error.code === 'CROSS_SCOPE_FORBIDDEN'
        ? 'SUPPRESSED'
        : 'UNKNOWN_SCOPE'
    );
  }
}
