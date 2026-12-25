import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logSecurityCommandEvent } from '../commands/securityCommandLogging';
import { TEST_SESSIONS_RETIRED } from './canonicalExecutionScopeResolver';

/** `permission-denied`: loaded clients retry `failed-precondition` as an internal error. */
export function testSessionsRetiredHttpsError(): HttpsError {
  return new HttpsError(
    'permission-denied',
    'Тестовые сессии больше не поддерживаются. Откройте раздел заново. Test Sessions are retired. Reopen this section.',
    { code: TEST_SESSIONS_RETIRED, retryable: false }
  );
}

function refuse(endpoint: string, uid: string | undefined): never {
  logSecurityCommandEvent({
    actor: uid ? { kind: 'account', id: uid } : { kind: 'guest' },
    commandKind: endpoint,
    resultCode: TEST_SESSIONS_RETIRED,
    scope: 'TEST',
  });
  throw testSessionsRetiredHttpsError();
}

/**
 * Runs before every callable, including those that never resolve a scope and would
 * otherwise drop the field and answer from LIVE. Old tabs make this permanent.
 */
export function refuseRequestedTestSession(
  endpoint: string,
  request: Pick<CallableRequest<unknown>, 'auth' | 'data'>
): void {
  const { data } = request;
  if (
    data &&
    typeof data === 'object' &&
    (data as Record<string, unknown>).requestedTestSessionId !== undefined
  ) {
    refuse(endpoint, request.auth?.uid);
  }
}

/** Handler of the two Test Session Functions until they are deleted. Reads nothing. */
export function createRetiredTestSessionHandler(endpoint: string) {
  return async (request: Pick<CallableRequest<unknown>, 'auth'>): Promise<never> => {
    if (!request.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Authentication is required.');
    }
    return refuse(endpoint, request.auth.uid);
  };
}
