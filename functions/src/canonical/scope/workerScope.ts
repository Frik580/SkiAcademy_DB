import {
  assertLiveCanonicalScope,
  PersistedCanonicalScopeError,
  type CanonicalExecutionScope,
} from '@ski-academy/shared-domain';

/**
 * Scope of a background work item. A TEST item (possible only after a restore from an old
 * backup) gives `undefined`: the worker leaves it untouched. A malformed item throws.
 */
export function workerExecutionScope(source: unknown): CanonicalExecutionScope | undefined {
  try {
    return assertLiveCanonicalScope(source);
  } catch (error) {
    if (error instanceof PersistedCanonicalScopeError && error.code === 'CROSS_SCOPE_FORBIDDEN') {
      return undefined;
    }
    throw error;
  }
}
