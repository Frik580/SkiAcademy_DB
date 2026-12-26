import { z } from 'zod';
import { TestSessionIdSchema } from './identifiers';

/**
 * Persisted scope marker. Every new record is `live` (ADR-0012). `test` stays
 * readable only so that a record restored from an old backup is recognised and refused.
 */
export const DataScopeSchema = z.enum(['live', 'test']);

export const CanonicalExecutionScopeSchema = z.object({ dataScope: z.literal('live') }).strict();

/** The only execution scope of an environment. Test work runs in Staging or emulators. */
export type CanonicalExecutionScope = Readonly<z.output<typeof CanonicalExecutionScopeSchema>>;

export type PersistedCanonicalScopeErrorCode =
  'MALFORMED_PERSISTED_SCOPE' | 'CROSS_SCOPE_FORBIDDEN';

export class PersistedCanonicalScopeError extends Error {
  constructor(readonly code: PersistedCanonicalScopeErrorCode) {
    super(code);
    this.name = 'PersistedCanonicalScopeError';
  }
}

export const LIVE_CANONICAL_EXECUTION_SCOPE: CanonicalExecutionScope = Object.freeze({
  dataScope: 'live',
});

export function canonicalScopeFields(scope: CanonicalExecutionScope): CanonicalExecutionScope {
  return { dataScope: scope.dataScope };
}

/** Part of idempotency, claim and guard keys. Changing it would repeat old commands. */
export function canonicalScopeKeyParts(scope: CanonicalExecutionScope): readonly string[] {
  return [scope.dataScope];
}

/**
 * Accepts LIVE records only. A missing `dataScope` means LIVE: several collections
 * are unscoped by design. TEST and malformed records are never converted to LIVE.
 */
export function assertLiveCanonicalScope(persisted: unknown): CanonicalExecutionScope {
  if (!persisted || typeof persisted !== 'object' || Array.isArray(persisted)) {
    throw new PersistedCanonicalScopeError('MALFORMED_PERSISTED_SCOPE');
  }
  const { dataScope, testSessionId } = persisted as Record<string, unknown>;
  if ((dataScope === undefined || dataScope === 'live') && testSessionId === undefined) {
    return LIVE_CANONICAL_EXECUTION_SCOPE;
  }
  throw new PersistedCanonicalScopeError(
    dataScope === 'test' && TestSessionIdSchema.safeParse(testSessionId).success
      ? 'CROSS_SCOPE_FORBIDDEN'
      : 'MALFORMED_PERSISTED_SCOPE'
  );
}

/**
 * Read visibility. A hidden record looks like a missing one. Do not scatter
 * `dataScope === undefined || dataScope === 'live'` across readers.
 */
export function isLiveCanonicalRecord(persisted: unknown): boolean {
  try {
    assertLiveCanonicalScope(persisted);
    return true;
  } catch {
    return false;
  }
}
