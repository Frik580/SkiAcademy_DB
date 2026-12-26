import type {
  DocumentSnapshot,
  QueryDocumentSnapshot,
  QuerySnapshot,
} from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import type { z } from 'zod';
import { isLiveCanonicalRecord } from '@ski-academy/shared-domain';
import { rejectRequestedTestSession } from '../scope/retiredTestSessions';

export function parseIfLive<T>(
  persisted: unknown,
  parse: (value: Record<string, unknown> | undefined) => T | undefined
): T | undefined {
  if (!isLiveCanonicalRecord(persisted ?? {})) return undefined;
  return parse(persisted as Record<string, unknown> | undefined);
}

export function liveDocs(docs: readonly QueryDocumentSnapshot[]): QueryDocumentSnapshot[] {
  return docs.filter((doc) => isLiveCanonicalRecord(doc.data() ?? {}));
}

/** A TEST or malformed record looks like a missing one. */
export function hideSnapshotUnlessLive(snapshot: DocumentSnapshot): DocumentSnapshot {
  if (!snapshot.exists || isLiveCanonicalRecord(snapshot.data() ?? {})) return snapshot;
  return {
    exists: false,
    id: snapshot.id,
    ref: snapshot.ref,
    data: () => undefined,
    get: () => undefined,
  } as unknown as DocumentSnapshot;
}

export function liveQuerySnapshot(snapshot: QuerySnapshot): QuerySnapshot {
  const docs = liveDocs(snapshot.docs);
  return {
    ...snapshot,
    docs,
    empty: docs.length === 0,
    size: docs.length,
    forEach: (callback: (doc: QueryDocumentSnapshot) => void) => {
      docs.forEach(callback);
    },
  } as QuerySnapshot;
}

export function parseReadModelCallableData<T>(schema: z.ZodType<T>, data: unknown): T {
  rejectRequestedTestSession(data);
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'The request is invalid.');
  }
  return parsed.data;
}
