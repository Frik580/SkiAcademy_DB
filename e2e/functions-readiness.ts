import { functionsCallableUrl } from './emulator-config';
import { diagnose } from '../scripts/e2eDiagnostics.mjs';

let readinessCall = 0;
const FUNCTIONS_READINESS_PROBE = 'optimizeImage';
const FUNCTIONS_READINESS_TIMEOUT_MS = 60_000;
const FUNCTIONS_READINESS_RETRY_INTERVAL_MS = 250;
const FUNCTIONS_READINESS_ATTEMPT_TIMEOUT_MS = 3_000;
const FUNCTIONS_READINESS_STABLE_PROBES = 3;
const FUNCTIONS_READINESS_STABLE_INTERVAL_MS = 500;
/** The emulator itself gives up on starting a worker after 30 s. */
const FUNCTIONS_WARMUP_ATTEMPT_TIMEOUT_MS = 30_000;
const FUNCTIONS_WARMUP_BATCH = 3;

/** What the client cabinet reads on load, with how many of these reads it sends at once. */
export const CABINET_FUNCTIONS: Readonly<Record<string, number>> = {
  queryManagedParticipantPickerReadModels: 1,
  queryParticipantProgressReadModels: 1,
  queryParticipantAchievementsReadModels: 1,
  queryLessonBookingReadModels: 2,
  queryCourseEnrollmentReadModels: 2,
  queryParticipantLessonFeedbackReadModels: 2,
  queryScopedClientDocuments: 2,
  queryCourseCatalogReadModels: 1,
  queryBookingInstructorCatalogueReadModels: 1,
  queryBookingProposalReadModels: 1,
  queryBookingChangeRequestReadModels: 1,
  queryInstructorReviewReadModels: 1,
};

async function probeFunctionsHttp(functionName: string): Promise<boolean> {
  try {
    const response = await fetch(functionsCallableUrl(functionName), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(FUNCTIONS_READINESS_ATTEMPT_TIMEOUT_MS),
    });
    if (response.status !== 400) {
      await response.body?.cancel();
      return false;
    }
    // No image URL: validation returns before cache, admission or upstream I/O.
    return (await response.text()) === 'Missing u parameter';
  } catch {
    return false;
  }
}

async function probeFunctionsCallable(
  functionName: string,
  timeoutMs = FUNCTIONS_READINESS_ATTEMPT_TIMEOUT_MS
): Promise<boolean> {
  try {
    const response = await fetch(functionsCallableUrl(functionName), {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      // Missing callable envelope is rejected by the SDK before admission or
      // domain handlers. Readiness must not write counters or contend on them.
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 400) {
      await response.body?.cancel();
      return false;
    }
    // A domain validation error can also be HTTP 400, after admission writes.
    // Only the SDK's rejection of the missing envelope proves this safe path.
    const body = await response.json();
    return body?.error?.status === 'INVALID_ARGUMENT' && body.error.message === 'Bad Request';
  } catch {
    return false;
  }
}

async function probeFunctionsRuntimeReady() {
  const [httpReady, guestCallableReady, authCallableReady, kaspiCallableReady] = await Promise.all([
    probeFunctionsHttp(FUNCTIONS_READINESS_PROBE),
    probeFunctionsCallable('executeGuestCanonicalCommand'),
    probeFunctionsCallable('executeCanonicalCommand'),
    // Guest status mounts payment reads too. A cold payment worker can occupy
    // the browser's emulator connections and queue the next enrollment read.
    probeFunctionsCallable('queryKaspiPayments'),
  ]);
  return { httpReady, guestCallableReady, authCallableReady, kaspiCallableReady };
}

/**
 * Poll until the Functions emulator serves callable traffic reliably. `firebase emulators:exec`
 * waits for initial emulator startup, but Playwright then starts Vite which can trigger
 * Functions reloads on Windows. Run this after the web server is up (e.g. test.beforeAll).
 */
export async function waitForFunctionsEmulatorReady(
  functionName = FUNCTIONS_READINESS_PROBE,
  timeoutMs = FUNCTIONS_READINESS_TIMEOUT_MS
): Promise<void> {
  const started = Date.now();
  const deadline = started + timeoutMs;
  const call = `${process.pid}-${++readinessCall}`;
  // Capture before the first await: includes the spec/hook or global setup caller.
  const caller = new Error().stack
    ?.split('\n')
    .slice(2, 6)
    .map((line) => line.trim());
  diagnose('functions-readiness:start', { call, caller, timeoutMs });
  let attempts = 0;
  let nextProgress = started;
  let checks;
  let lastReady = false;
  let stableProbes = 0;

  while (Date.now() < deadline) {
    attempts += 1;
    checks = await probeFunctionsRuntimeReady();
    lastReady = Object.values(checks).every(Boolean);
    if (Date.now() >= nextProgress) {
      diagnose('functions-readiness:progress', {
        call,
        attempts,
        stableProbes,
        checks,
        ready: lastReady,
        elapsedMs: Date.now() - started,
      });
      nextProgress = Date.now() + 5_000;
    }
    if (lastReady) {
      stableProbes += 1;
      if (stableProbes >= FUNCTIONS_READINESS_STABLE_PROBES) {
        diagnose('functions-readiness:ready', { call, attempts, elapsedMs: Date.now() - started });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, FUNCTIONS_READINESS_STABLE_INTERVAL_MS));
      continue;
    }

    stableProbes = 0;
    await new Promise((resolve) => setTimeout(resolve, FUNCTIONS_READINESS_RETRY_INTERVAL_MS));
  }

  diagnose('functions-readiness:timeout', {
    call,
    attempts,
    stableProbes,
    checks,
    ready: lastReady,
    elapsedMs: Date.now() - started,
  });
  throw new Error(
    `Functions emulator did not become ready for "${functionName}" at ${functionsCallableUrl(functionName)} within ${timeoutMs}ms. ` +
      'Ensure E2E runs via `npm run test:e2e` so auth, firestore, functions, and storage emulators are started.'
  );
}

/**
 * Start the workers of the client cabinet before the first test. The emulator runs a separate
 * process for every function and for every parallel call of it, and the browser keeps at most six
 * connections to its port. On a slow machine the first cabinet of a run then waits for a dozen cold
 * starts one wave after another, which says nothing about the cabinet itself.
 */
export async function warmCabinetFunctions(
  timeoutMs = FUNCTIONS_READINESS_TIMEOUT_MS
): Promise<void> {
  const started = Date.now();
  const warm = async ([name, parallel]: [string, number]) => {
    const probe = () => probeFunctionsCallable(name, FUNCTIONS_WARMUP_ATTEMPT_TIMEOUT_MS);
    const functionStarted = Date.now();
    while (!(await Promise.all(Array.from({ length: parallel }, probe))).every(Boolean)) {
      if (Date.now() - functionStarted >= timeoutMs) {
        throw new Error(`Cabinet function "${name}" did not start within ${timeoutMs}ms.`);
      }
      await new Promise((resolve) => setTimeout(resolve, FUNCTIONS_READINESS_RETRY_INTERVAL_MS));
    }
  };
  const functions = Object.entries(CABINET_FUNCTIONS);
  diagnose('cabinet-warmup:start', { functions: functions.length });
  for (let index = 0; index < functions.length; index += FUNCTIONS_WARMUP_BATCH) {
    await Promise.all(functions.slice(index, index + FUNCTIONS_WARMUP_BATCH).map(warm));
  }
  diagnose('cabinet-warmup:ready', { elapsedMs: Date.now() - started });
}
