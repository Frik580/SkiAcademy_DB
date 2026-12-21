import {
  CanonicalTimestampSchema,
  LIVE_CANONICAL_READ_SCOPE,
  PUBLIC_HOME_DETAILS_COLLECTION,
  PUBLIC_HOME_PATH,
  PUBLIC_HOME_SCHEMA_VERSION,
  PUBLIC_HOME_STATE_PATH,
  PublicHomeCourseDetailsSchema,
  PublicHomeSchema,
  compareCanonicalTimestamps,
  documentMatchesReadScope,
  publicHomeCourseDetailsPath,
  timestampFromDate,
  type CanonicalTimestamp,
} from '@ski-academy/shared-domain';
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  buildPublicHomeCandidate,
  publicHomeFingerprint,
  withoutServiceFields,
  type PublicHomeCandidate,
  type PublicHomeLimit,
} from './publicHomeProjection';

/** Closed to every client. The only fence between concurrent publishers. */
const PublicHomeStateSchema = z
  .object({
    schemaVersion: z.literal(PUBLIC_HOME_SCHEMA_VERSION),
    enabled: z.boolean(),
    revision: z.number().int().nonnegative(),
    sourceReadTime: CanonicalTimestampSchema.optional(),
    /** Absent while nothing is published. */
    homeFingerprint: z.string().optional(),
    detailsFingerprints: z.record(z.string(), z.string()),
    withdrawnReason: z.string().optional(),
    updatedAt: CanonicalTimestampSchema,
  })
  .strict();
export type PublicHomeState = Readonly<z.output<typeof PublicHomeStateSchema>>;

export type PublicHomeEventSource =
  | 'courses'
  | 'course_catalog_content'
  | 'instructors'
  | 'instructor_rating_summaries'
  | 'reconcile'
  | 'operator';

export type PublicHomeResult =
  'published' | 'unchanged' | 'superseded' | 'covered' | 'not_live' | 'disabled' | 'withdrawn';

export interface PublicHomeReport {
  readonly result: PublicHomeResult;
  readonly eventSource: PublicHomeEventSource;
  readonly buildMs?: number;
  readonly courses?: number;
  readonly instructors?: number;
  readonly changedDocuments?: number;
  readonly homeBytes?: number;
  readonly maxDetailsBytes?: number;
  readonly revision?: number;
  readonly limit?: PublicHomeLimit;
  readonly nearLimit?: boolean;
  /** Counts only. Identifiers stay in the operator report. */
  readonly excluded?: Readonly<Record<string, number>>;
}

function parseState(snapshot: DocumentSnapshot): PublicHomeState | undefined {
  const parsed = PublicHomeStateSchema.safeParse(snapshot.data());
  return parsed.success ? parsed.data : undefined;
}

/** The stop switch is honoured even when the rest of the state cannot be read. */
const isEnabled = (snapshot: DocumentSnapshot) => snapshot.get('enabled') !== false;

export async function readPublicHomeState(
  firestore: Firestore
): Promise<PublicHomeState | undefined> {
  return parseState(await firestore.doc(PUBLIC_HOME_STATE_PATH).get());
}

function publishedFingerprint(
  snapshot: DocumentSnapshot | undefined,
  schema: typeof PublicHomeSchema | typeof PublicHomeCourseDetailsSchema
): string | undefined {
  const parsed = schema.safeParse(snapshot?.data());
  if (!parsed.success) return undefined;
  return publicHomeFingerprint(withoutServiceFields(parsed.data));
}

function countExcluded(candidate: PublicHomeCandidate): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { reason } of candidate.excluded) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}

/**
 * Publishes one candidate atomically. `verify` compares against the documents that
 * are really there and repairs drift; an event publish trusts the stored state.
 */
export async function publishPublicHomeCandidate(
  firestore: Firestore,
  candidate: PublicHomeCandidate,
  options: { readonly verify: boolean; readonly now?: Date }
): Promise<{
  readonly result: PublicHomeResult;
  readonly revision: number;
  readonly changedDocuments: number;
}> {
  const now = timestampFromDate(options.now ?? new Date());
  const homeRef = firestore.doc(PUBLIC_HOME_PATH);
  const stateRef = firestore.doc(PUBLIC_HOME_STATE_PATH);
  const detailsRef = firestore.collection(PUBLIC_HOME_DETAILS_COLLECTION);
  return firestore.runTransaction(async (tx) => {
    const [stateDoc, homeDoc] = await tx.getAll(stateRef, homeRef);
    const state = parseState(stateDoc!);
    const publishedRevision = homeDoc!.get('revision');
    const revision = Math.max(
      state?.revision ?? 0,
      Number.isSafeInteger(publishedRevision) ? publishedRevision : 0
    );
    if (
      state?.sourceReadTime &&
      compareCanonicalTimestamps(state.sourceReadTime, candidate.sourceReadTime) > 0
    ) {
      return { result: 'superseded', revision, changedDocuments: 0 };
    }
    const enabled = isEnabled(stateDoc!);
    const withdraw = !enabled || Boolean(candidate.limit);
    // Without a readable state the published documents are unknown and must be listed.
    const actual =
      options.verify || withdraw || !state
        ? new Map((await tx.get(detailsRef)).docs.map((doc) => [doc.id, doc]))
        : undefined;
    const current: { home?: string; details: ReadonlyMap<string, string | undefined> } = actual
      ? {
          home: publishedFingerprint(homeDoc, PublicHomeSchema),
          details: new Map(
            [...actual].map(([id, doc]) => [
              id,
              publishedFingerprint(doc, PublicHomeCourseDetailsSchema),
            ])
          ),
        }
      : {
          home: homeDoc!.exists ? state!.homeFingerprint : undefined,
          details: new Map(Object.entries(state!.detailsFingerprints)),
        };

    const next = revision + 1;
    const service = { schemaVersion: PUBLIC_HOME_SCHEMA_VERSION, revision: next, updatedAt: now };
    let changedDocuments = 0;
    const targetDetails = withdraw ? {} : candidate.detailsFingerprints;
    for (const courseId of current.details.keys()) {
      if (Object.hasOwn(targetDetails, courseId)) continue;
      tx.delete(detailsRef.doc(courseId));
      changedDocuments += 1;
    }
    for (const [courseId, fingerprint] of Object.entries(targetDetails)) {
      if (current.details.get(courseId) === fingerprint) continue;
      tx.set(firestore.doc(publicHomeCourseDetailsPath(courseId)), {
        ...service,
        ...candidate.details.get(courseId)!,
      });
      changedDocuments += 1;
    }
    if (withdraw) {
      if (homeDoc!.exists) {
        tx.delete(homeRef);
        changedDocuments += 1;
      }
    } else if (current.home !== candidate.homeFingerprint) {
      tx.set(homeRef, {
        ...service,
        courses: candidate.courses,
        instructors: candidate.instructors,
      });
      changedDocuments += 1;
    }
    const nextState: PublicHomeState = {
      schemaVersion: PUBLIC_HOME_SCHEMA_VERSION,
      enabled,
      revision: changedDocuments ? next : revision,
      sourceReadTime: candidate.sourceReadTime,
      ...(withdraw ? {} : { homeFingerprint: candidate.homeFingerprint }),
      detailsFingerprints: targetDetails,
      ...(withdraw ? { withdrawnReason: enabled ? candidate.limit! : 'disabled' } : {}),
      updatedAt: now,
    };
    tx.set(stateRef, nextState);
    return {
      result: !enabled
        ? 'disabled'
        : withdraw
          ? 'withdrawn'
          : changedDocuments
            ? 'published'
            : 'unchanged',
      revision: nextState.revision,
      changedDocuments,
    };
  });
}

/**
 * Emergency stop and return. Turning the projection off removes every public
 * document in the same transaction: deleting `home` alone would leave details.
 */
export async function setPublicHomeEnabled(
  firestore: Firestore,
  enabled: boolean,
  now: Date = new Date()
): Promise<{ readonly deletedDocuments: number }> {
  const homeRef = firestore.doc(PUBLIC_HOME_PATH);
  const stateRef = firestore.doc(PUBLIC_HOME_STATE_PATH);
  return firestore.runTransaction(async (tx) => {
    const [stateDoc, homeDoc] = await tx.getAll(stateRef, homeRef);
    const state = parseState(stateDoc!);
    const details = enabled
      ? []
      : (await tx.get(firestore.collection(PUBLIC_HOME_DETAILS_COLLECTION))).docs;
    if (enabled && state?.enabled) return { deletedDocuments: 0 };
    const publishedRevision = homeDoc!.get('revision');
    if (!enabled) {
      details.forEach((doc) => tx.delete(doc.ref));
      if (homeDoc!.exists) tx.delete(homeRef);
    }
    tx.set(stateRef, {
      schemaVersion: PUBLIC_HOME_SCHEMA_VERSION,
      enabled,
      revision: Math.max(
        state?.revision ?? 0,
        Number.isSafeInteger(publishedRevision) ? publishedRevision : 0
      ),
      // Kept, so a build that started before the switch cannot win after it.
      ...(state?.sourceReadTime ? { sourceReadTime: state.sourceReadTime } : {}),
      detailsFingerprints: {},
      ...(enabled ? {} : { withdrawnReason: 'disabled' }),
      updatedAt: timestampFromDate(now),
    } satisfies PublicHomeState);
    return { deletedDocuments: enabled ? 0 : details.length + (homeDoc!.exists ? 1 : 0) };
  });
}

export async function rebuildPublicHome(
  firestore: Firestore,
  eventSource: PublicHomeEventSource,
  options: { readonly verify: boolean }
): Promise<PublicHomeReport> {
  const startedAt = Date.now();
  const candidate = await buildPublicHomeCandidate(firestore);
  const published = await publishPublicHomeCandidate(firestore, candidate, options);
  return {
    ...published,
    eventSource,
    buildMs: Date.now() - startedAt,
    courses: candidate.courses.length,
    instructors: candidate.instructors.length,
    homeBytes: candidate.homeBytes,
    maxDetailsBytes: candidate.maxDetailsBytes,
    ...(candidate.limit ? { limit: candidate.limit } : {}),
    nearLimit: candidate.nearLimit,
    excluded: countExcluded(candidate),
  };
}

/**
 * At most one running and one waiting rebuild per instance. Every event that
 * arrives during a build shares the waiting one, which reads after all of them.
 */
export function createPublicHomeRebuildQueue(
  run: (eventSource: PublicHomeEventSource) => Promise<PublicHomeReport>
) {
  let running: Promise<unknown> | undefined;
  let waiting: Promise<PublicHomeReport> | undefined;
  const start = (eventSource: PublicHomeEventSource) => {
    const current = run(eventSource);
    const settled = current
      .catch(() => undefined)
      .then(() => {
        if (running === settled) running = undefined;
      });
    running = settled;
    return current;
  };
  return (eventSource: PublicHomeEventSource): Promise<PublicHomeReport> => {
    if (!running) return start(eventSource);
    waiting ??= running.then(() => {
      waiting = undefined;
      return start(eventSource);
    });
    return waiting;
  };
}

export interface PublicHomeSourceChange {
  readonly eventSource: PublicHomeEventSource;
  readonly before?: Record<string, unknown>;
  readonly after?: Record<string, unknown>;
  /** Commit time of the written document. Absent for a deletion. */
  readonly updateTime?: CanonicalTimestamp;
}

/** Event entry point: skips TEST-only writes and writes an earlier build already covers. */
export async function handlePublicHomeSourceChange(
  firestore: Firestore,
  change: PublicHomeSourceChange,
  enqueue: (eventSource: PublicHomeEventSource) => Promise<PublicHomeReport>
): Promise<PublicHomeReport> {
  const { eventSource } = change;
  const live = [change.before, change.after].some(
    (data) => data && documentMatchesReadScope(LIVE_CANONICAL_READ_SCOPE, data)
  );
  if (!live) return { result: 'not_live', eventSource };
  const snapshot = await firestore.doc(PUBLIC_HOME_STATE_PATH).get();
  if (!isEnabled(snapshot)) return { result: 'disabled', eventSource };
  const state = parseState(snapshot);
  if (
    change.updateTime &&
    state?.sourceReadTime &&
    // After the projection is turned back on nothing is published yet.
    (state.homeFingerprint || state.withdrawnReason) &&
    compareCanonicalTimestamps(state.sourceReadTime, change.updateTime) >= 0
  ) {
    return { result: 'covered', eventSource, revision: state.revision };
  }
  return enqueue(eventSource);
}
