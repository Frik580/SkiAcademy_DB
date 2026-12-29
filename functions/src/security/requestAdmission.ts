import { createHmac } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { deriveGuestReservationActorKey } from '../canonical/commands/guestReservationActorKey';

interface WaitingRequest {
  limit: number;
  now: number;
  cost: number;
  onAttempt?: () => void;
  resolve: (allowed: boolean) => void;
  reject: (error: unknown) => void;
}

/**
 * A transaction that takes longer no longer holds the requests waiting behind it: they start
 * their own, and Firestore decides between the two as it does between instances.
 */
const STALLED_TRANSACTION_MS = 10_000;

/** Requests of this instance that wait for their counter, by document key. */
const waitingByFirestore = new WeakMap<Firestore, Map<string, WaitingRequest[]>>();

/**
 * One bounded document per principal/operation. No history queries or scheduler.
 *
 * Requests that arrive while this instance is already updating the same counter share the
 * next transaction instead of competing with it. Nobody joins a transaction that has started.
 *
 * `cost` is for a request that does the work of several: it is counted as that many, and
 * refused as a whole when they would not all fit.
 */
export async function admitRequest(
  firestore: Firestore,
  key: string,
  limit: number,
  now = Date.now(),
  onAttempt?: () => void,
  cost = 1
): Promise<void> {
  const allowed = await new Promise<boolean>((resolve, reject) => {
    let waitingByKey = waitingByFirestore.get(firestore);
    if (!waitingByKey) waitingByFirestore.set(firestore, (waitingByKey = new Map()));
    const request: WaitingRequest = { limit, now, cost, onAttempt, resolve, reject };
    const waiting = waitingByKey.get(key);
    if (waiting) {
      waiting.push(request);
      return;
    }
    const queue = [request];
    waitingByKey.set(key, queue);
    void admitWaiting(firestore, key, queue, waitingByKey);
  });
  if (!allowed)
    throw new HttpsError('resource-exhausted', 'Too many requests. Retry later.', {
      retryAfterSeconds: 60,
    });
}

async function admitWaiting(
  firestore: Firestore,
  key: string,
  queue: WaitingRequest[],
  waitingByKey: Map<string, WaitingRequest[]>
): Promise<void> {
  while (queue.length > 0) {
    const batch = queue.splice(0);
    let stalled = false;
    const timer = setTimeout(() => {
      stalled = true;
      void admitWaiting(firestore, key, queue, waitingByKey);
    }, STALLED_TRANSACTION_MS);
    try {
      const allowed = await admitBatch(firestore, key, batch);
      batch.forEach((request, index) => request.resolve(allowed[index]));
    } catch (error) {
      // Fail closed: without a committed counter nobody in the batch is admitted.
      batch.forEach((request) => request.reject(error));
    } finally {
      clearTimeout(timer);
    }
    // The queue already belongs to the run that the timer started.
    if (stalled) return;
  }
  waitingByKey.delete(key);
}

/** Applies the requests in arrival order, exactly as separate consecutive transactions would. */
function admitBatch(
  firestore: Firestore,
  key: string,
  batch: readonly WaitingRequest[]
): Promise<boolean[]> {
  const ref = firestore.doc(`security_request_limits/${key}`);
  return firestore.runTransaction(async (tx) => {
    batch.forEach((request) => request.onAttempt?.());
    const data = (await tx.get(ref)).data();
    let storedCount: unknown = data?.count;
    let storedResetAt: unknown = data?.resetAt;
    let next: { count: number; resetAt: number } | undefined;
    const allowed = batch.map(({ limit, now, cost }) => {
      const windowEnd =
        typeof storedResetAt === 'number' && storedResetAt > now ? storedResetAt : undefined;
      const count = windowEnd === undefined ? 0 : Number(storedCount);
      if (!Number.isFinite(count) || count + cost > limit) return false;
      next = { count: count + cost, resetAt: windowEnd ?? now + 60_000 };
      storedCount = next.count;
      storedResetAt = next.resetAt;
      return true;
    });
    if (next) tx.set(ref, { ...next, deleteAt: new Date(next.resetAt + 86_400_000) });
    return allowed;
  });
}

export function requestPrincipalKey(request: CallableRequest<unknown>, secret: string): string {
  if (!secret) throw new HttpsError('failed-precondition', 'Request admission is unavailable.');
  if (request.auth?.uid) {
    return createHmac('sha256', secret).update(`account:${request.auth.uid}`).digest('hex');
  }
  const forwardedFor =
    request.rawRequest.headers['x-forwarded-for'] ??
    (process.env.FUNCTIONS_EMULATOR === 'true'
      ? // Windows emulator workers use named pipes, which have no remoteAddress.
        // Keep missing-address local traffic in one loopback quota; never use this
        // fallback for deployed ingress.
        (request.rawRequest.socket?.remoteAddress ?? '127.0.0.1')
      : undefined);
  const key = deriveGuestReservationActorKey(forwardedFor, secret);
  if (!key) throw new HttpsError('failed-precondition', 'Request admission is unavailable.');
  return key;
}
