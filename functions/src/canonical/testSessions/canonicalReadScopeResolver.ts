import {
  canonicalReadScopeFromExecution,
  LIVE_CANONICAL_READ_SCOPE,
  type AccountId,
  type CanonicalReadScope,
} from '@ski-academy/shared-domain';
import {
  CanonicalExecutionScopeError,
  TEST_SESSIONS_RETIRED,
  resolveCanonicalExecutionScope,
  type CanonicalExecutionScopeStore,
} from './canonicalExecutionScopeResolver';
import { requireActiveAccount } from '../../security/activeAccount';

export interface ResolveCanonicalReadScopeInput {
  readonly accountId?: AccountId;
  readonly accountLifecycleStatus?: 'active' | 'disabled';
  readonly isAdministrator: boolean;
  readonly requestedTestSessionId?: unknown;
}

/**
 * Server-authoritative read scope. Same authority as commands: LIVE or refused.
 * Clients cannot pass `dataScope` or a `testSessionId` as authority.
 */
export async function resolveCanonicalReadScope(
  store: Pick<CanonicalExecutionScopeStore, 'readAccount' | 'readTestActor'>,
  input: ResolveCanonicalReadScopeInput
): Promise<CanonicalReadScope> {
  const { accountId, ...rest } = input;
  if (input.requestedTestSessionId !== undefined) {
    throw new CanonicalExecutionScopeError(TEST_SESSIONS_RETIRED);
  }
  if (!accountId) return LIVE_CANONICAL_READ_SCOPE;

  // Firestore-backed readers validate the actual record, never a caller-supplied
  // 'active' hint. Bootstrap commands use the execution resolver separately.
  let accountRecord: Record<string, unknown> | undefined;
  if (store.readAccount) {
    accountRecord = await store.readAccount(accountId);
    requireActiveAccount(accountId, accountRecord);
  }
  return canonicalReadScopeFromExecution(
    await resolveCanonicalExecutionScope(store, { ...rest, accountId, accountRecord })
  );
}

export function peelRequestedTestSessionId(data: unknown): {
  readonly rest: unknown;
  readonly requestedTestSessionId?: unknown;
} {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { rest: data };
  }
  if (!('requestedTestSessionId' in data)) {
    return { rest: data };
  }
  const { requestedTestSessionId, ...rest } = data as Record<string, unknown>;
  return {
    rest,
    ...(requestedTestSessionId === undefined ? {} : { requestedTestSessionId }),
  };
}
