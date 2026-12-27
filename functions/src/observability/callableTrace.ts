import { COMMAND_KINDS } from '@ski-academy/shared-domain';
import { info } from 'firebase-functions/logger';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  PRIVATE_CLIENT_COLLECTIONS,
  PUBLIC_CLIENT_COLLECTIONS,
} from '../security/clientCollections';
import { modulesLoadedAt } from './moduleStartup';

const KNOWN_COMMAND_KINDS: ReadonlySet<unknown> = new Set(COMMAND_KINDS);
const KNOWN_COLLECTIONS: ReadonlySet<unknown> = new Set([
  ...PUBLIC_CLIENT_COLLECTIONS,
  ...PRIVATE_CLIENT_COLLECTIONS,
]);
/** Shape of every read scope. Identifiers carry digits, capitals or separators other than `_`. */
const SCOPE_NAME = /^[a-z_]{1,40}$/;

let requestsStarted = 0;
let requestsInFlight = 0;

export interface CallableTrace {
  /** Accumulates, because guest commands pass two counters. */
  admission(run: (onAttempt: () => void) => Promise<void>): Promise<void>;
  handler<R>(run: () => Promise<R>): Promise<R>;
}

function field(value: unknown, name: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[name] : undefined;
}

/**
 * Client input reaches the log only when it equals a known constant. The read scope is
 * taken from the server result, never from the request, and only when it looks like a name.
 */
function describeRequest(data: unknown, result: unknown) {
  const kind = field(data, 'kind');
  const collection = field(data, 'collection');
  const scope = field(result, 'scope');
  return {
    ...(KNOWN_COMMAND_KINDS.has(kind) ? { commandKind: kind } : {}),
    ...(KNOWN_COLLECTIONS.has(collection) ? { collection } : {}),
    ...(typeof scope === 'string' && SCOPE_NAME.test(scope) ? { scope } : {}),
  };
}

/**
 * One log line per callable request with the duration of each stage. Cloud Run latency minus
 * `totalMs` is everything outside this wrapper: token check, parsing, sending the response and,
 * for a cold request, container startup. A request waited for startup when `instanceAgeMs` is
 * close to `startupMs`; `firstOnInstance` marks only one of the requests that waited together.
 * No identifiers, payload values or error messages are logged.
 */
export async function traceCallable<R>(
  endpoint: string,
  data: unknown,
  run: (trace: CallableTrace) => Promise<R>
): Promise<R> {
  const startedAt = performance.now();
  const startupMs = modulesLoadedAt();
  const firstOnInstance = requestsStarted === 0;
  requestsStarted += 1;
  requestsInFlight += 1;
  const concurrentRequests = requestsInFlight;
  let admissionMs = 0;
  let admissionAttempts = 0;
  let handlerMs: number | undefined;
  let result: R | undefined;
  let outcome = 'ok';

  const trace: CallableTrace = {
    async admission(admit) {
      const from = performance.now();
      try {
        await admit(() => {
          admissionAttempts += 1;
        });
      } finally {
        admissionMs += performance.now() - from;
      }
    },
    async handler(handle) {
      const from = performance.now();
      try {
        return await handle();
      } finally {
        handlerMs = performance.now() - from;
      }
    },
  };

  try {
    result = await run(trace);
    return result;
  } catch (error) {
    outcome = error instanceof HttpsError ? error.code : 'internal';
    throw error;
  } finally {
    requestsInFlight -= 1;
    try {
      info('Callable request trace', {
        endpoint,
        outcome,
        ...describeRequest(data, result),
        totalMs: Math.round(performance.now() - startedAt),
        admissionMs: Math.round(admissionMs),
        admissionAttempts,
        ...(handlerMs === undefined ? {} : { handlerMs: Math.round(handlerMs) }),
        concurrentRequests,
        firstOnInstance,
        instanceAgeMs: Math.round(startedAt),
        ...(startupMs === undefined ? {} : { startupMs: Math.round(startupMs) }),
      });
    } catch {
      // Diagnostics must never change the result of a request.
    }
  }
}
