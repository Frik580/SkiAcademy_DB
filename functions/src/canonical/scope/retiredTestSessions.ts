import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logSecurityCommandEvent } from '../commands/securityCommandLogging';

export const TEST_SESSIONS_RETIRED = 'TEST_SESSIONS_RETIRED';

/** `permission-denied`: loaded clients retry `failed-precondition` as an internal error. */
export function testSessionsRetiredHttpsError(): HttpsError {
  return new HttpsError(
    'permission-denied',
    'Тестовые сессии больше не поддерживаются. Откройте раздел заново. Test Sessions are retired. Reopen this section.',
    { code: TEST_SESSIONS_RETIRED, retryable: false }
  );
}

/**
 * ADR-0012: a requested session is refused, never ignored. Dropping the field would run
 * a TEST request of an old tab against LIVE data, so this check has no end date.
 */
export function rejectRequestedTestSession(data: unknown): void {
  if (
    data &&
    typeof data === 'object' &&
    (data as Record<string, unknown>).requestedTestSessionId !== undefined
  ) {
    throw testSessionsRetiredHttpsError();
  }
}

/** Runs before every callable, ahead of request admission and any Firestore read. */
export function refuseRequestedTestSession(
  endpoint: string,
  request: Pick<CallableRequest<unknown>, 'auth' | 'data'>
): void {
  try {
    rejectRequestedTestSession(request.data);
  } catch (error) {
    const uid = request.auth?.uid;
    logSecurityCommandEvent({
      actor: uid ? { kind: 'account', id: uid } : { kind: 'guest' },
      commandKind: endpoint,
      resultCode: TEST_SESSIONS_RETIRED,
      scope: 'TEST',
    });
    throw error;
  }
}
