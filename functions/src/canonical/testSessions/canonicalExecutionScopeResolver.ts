import type { Firestore } from 'firebase-admin/firestore';
import {
  canonicalPaths,
  documentMatchesReadScope,
  normalizeFirestoreDocument,
  LIVE_CANONICAL_EXECUTION_SCOPE,
  type AccountId,
  type CanonicalDocumentPath,
  type CanonicalExecutionScope,
  type TestSessionId,
} from '@ski-academy/shared-domain';

export const TEST_SESSIONS_RETIRED = 'TEST_SESSIONS_RETIRED';

export type CanonicalExecutionScopeErrorCode = typeof TEST_SESSIONS_RETIRED;

export class CanonicalExecutionScopeError extends Error {
  constructor(readonly code: CanonicalExecutionScopeErrorCode) {
    super(code);
    this.name = 'CanonicalExecutionScopeError';
  }
}

export interface CanonicalExecutionScopeStore {
  readAccount?(accountId: AccountId): Promise<Record<string, unknown> | undefined>;
  readTestActor(accountId: AccountId): Promise<Record<string, unknown> | undefined>;
  readTestActorAssignment(accountId: AccountId): Promise<Record<string, unknown> | undefined>;
  readTestSession(testSessionId: TestSessionId): Promise<Record<string, unknown> | undefined>;
}

function toFirestorePath(path: CanonicalDocumentPath): string {
  return path.startsWith('/') ? path.slice(1) : path;
}

async function readCanonicalDocument(
  firestore: Firestore,
  path: CanonicalDocumentPath
): Promise<Record<string, unknown> | undefined> {
  const normalized = toFirestorePath(path);
  const [collectionId, documentId] = normalized.split('/');
  if (!collectionId || !documentId || normalized.split('/').length !== 2) {
    throw new Error(`Unexpected canonical document path: ${normalized}`);
  }
  const snapshot = await firestore.collection(collectionId).doc(documentId).get();
  if (!snapshot.exists) return undefined;
  return normalizeFirestoreDocument(snapshot.data() as Record<string, unknown> | undefined);
}

export function createFirestoreCanonicalExecutionScopeStore(
  firestore: Firestore
): CanonicalExecutionScopeStore {
  return {
    readAccount(accountId) {
      return readCanonicalDocument(firestore, canonicalPaths.account(accountId));
    },
    readTestActor(accountId) {
      return readCanonicalDocument(firestore, canonicalPaths.testActor(accountId));
    },
    readTestActorAssignment(accountId) {
      return readCanonicalDocument(firestore, canonicalPaths.testActorAssignment(accountId));
    },
    readTestSession(testSessionId) {
      return readCanonicalDocument(firestore, canonicalPaths.testSession(testSessionId));
    },
  };
}

export interface ResolveCanonicalExecutionScopeInput {
  readonly accountId: AccountId;
  readonly accountLifecycleStatus?: 'active' | 'disabled';
  readonly isAdministrator: boolean;
  /** Persisted `users/{accountId}`, when the caller has already read it. */
  readonly accountRecord?: Record<string, unknown>;
  readonly requestedTestSessionId?: unknown;
}

/**
 * ADR-0012: every accepted operation is LIVE. A requested session is refused, never
 * ignored: dropping it would run a TEST command from an old tab against LIVE data.
 * The Account's own scope is checked too, so a TEST Account stays refused after its
 * `test_actors` record is gone.
 */
export async function resolveCanonicalExecutionScope(
  store: Pick<CanonicalExecutionScopeStore, 'readTestActor'>,
  input: ResolveCanonicalExecutionScopeInput
): Promise<CanonicalExecutionScope> {
  if (
    input.requestedTestSessionId !== undefined ||
    (input.accountRecord !== undefined &&
      !documentMatchesReadScope(LIVE_CANONICAL_EXECUTION_SCOPE, input.accountRecord)) ||
    (await store.readTestActor(input.accountId))
  ) {
    throw new CanonicalExecutionScopeError(TEST_SESSIONS_RETIRED);
  }
  return LIVE_CANONICAL_EXECUTION_SCOPE;
}
