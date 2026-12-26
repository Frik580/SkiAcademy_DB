import {
  assertLiveCanonicalScope,
  CanonicalCommandError,
  PersistedCanonicalScopeError,
  type Account,
  type AccountId,
  type CanonicalExecutionScope,
  type CorrelationId,
} from '@ski-academy/shared-domain';

export function crossScopeCommandError(
  correlationId: CorrelationId,
  reason: 'malformed' | 'conflict' = 'conflict'
): CanonicalCommandError {
  return new CanonicalCommandError('cross_scope_forbidden', {
    correlationId,
    details: { reason },
  });
}

/** A record used by a scoped command must be LIVE. TEST and malformed records stop it. */
export function assertLiveSubject(input: {
  readonly correlationId: CorrelationId;
  readonly scope?: CanonicalExecutionScope;
  readonly persisted: unknown;
}): void {
  if (!input.scope) return;
  try {
    assertLiveCanonicalScope(input.persisted);
  } catch (error) {
    if (error instanceof PersistedCanonicalScopeError) {
      throw crossScopeCommandError(
        input.correlationId,
        error.code === 'MALFORMED_PERSISTED_SCOPE' ? 'malformed' : 'conflict'
      );
    }
    throw error;
  }
}

export function assertPayerAccountAuthority(input: {
  readonly correlationId: CorrelationId;
  readonly scope?: CanonicalExecutionScope;
  readonly accountId: AccountId;
  readonly account: Account;
}): void {
  if (input.account.accountId !== input.accountId) {
    throw crossScopeCommandError(input.correlationId);
  }
  assertLiveSubject({ ...input, persisted: input.account });
}
