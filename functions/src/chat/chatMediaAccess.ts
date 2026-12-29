import type { Firestore } from 'firebase-admin/firestore';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { isLiveCanonicalRecord, type Account } from '@ski-academy/shared-domain';
import { requireActiveAccount } from '../security/activeAccount';
import { requireAdministratorAccountSessionPolicy } from '../security/administratorSession';

export type AuthorizedChatContext = {
  account: Account;
  profile: FirebaseFirestore.DocumentData;
  assignedInstructor: boolean;
  hasParticipantAccess: () => Promise<boolean>;
};

export function parseChatMediaPath(path: unknown) {
  if (typeof path !== 'string' || path.length > 1024)
    throw new HttpsError('invalid-argument', 'Invalid media path');
  const match = /^chat\/([^/]+)\/(.+)$/.exec(path);
  const parts = match ? { threadId: match[1], fileName: match[2] } : undefined;
  if (
    !parts ||
    [parts.threadId, ...parts.fileName.split('/')].some(
      (value) => !/^[a-zA-Z0-9_.-]+$/.test(value) || value === '.' || value === '..'
    )
  )
    throw new HttpsError('invalid-argument', 'Invalid media path');
  return { ...parts, path };
}

type ReadChatDocument = (name: string) => Promise<FirebaseFirestore.DocumentData | undefined>;
type ChatDocument = FirebaseFirestore.DocumentSnapshot;

/** The only place that decides who may use a chat. Reads nothing outside its transaction. */
async function authorizeChatScope(
  tx: Transaction,
  read: ReadChatDocument,
  uid: string,
  path: ReturnType<typeof parseChatMediaPath>,
  token: DecodedIdToken | undefined,
  messageAccess: boolean,
  onAuthorized?: (tx: Transaction, context: AuthorizedChatContext) => Promise<void>
) {
  const account = await read(`users/${uid}`);
  const canonicalAccount = requireActiveAccount(uid, account);
  if (!account) throw new HttpsError('permission-denied', 'Inactive account');
  const admin = account.role === 'admin';
  // ADR-0012: a former TEST Account is refused by its own record.
  if (!isLiveCanonicalRecord(account)) {
    throw new HttpsError('permission-denied', 'TEST chat access is retired');
  }
  if (admin) requireAdministratorAccountSessionPolicy(account, token);
  const booking = await read(`bookings/${path.threadId}`);
  const course = await read(`courses/${path.threadId}`);
  // A collision cannot use the course branch to bypass Booking authorization.
  const subject = booking ?? course;
  if (
    !subject ||
    !isLiveCanonicalRecord(subject) ||
    (booking && course && !isLiveCanonicalRecord(course))
  )
    throw new HttpsError('permission-denied', 'Invalid media scope');
  const canonicalBooking = booking?.party && booking.occurrence;
  // Existing historical chat only; canonical/mixed records never fall back.
  const legacyBooking = booking && !('party' in booking) && !('occurrence' in booking);
  const instructorIds = booking
    ? [canonicalBooking?.instructorId ?? (legacyBooking ? booking.instructorId : undefined)]
    : (course?.instructorRosterIds ?? course?.instructorIds ?? []);
  let assignedInstructor =
    typeof account.instructorId === 'string' &&
    Array.isArray(instructorIds) &&
    instructorIds.includes(account.instructorId);
  // The existing Rules allow this branch for legacy enrollment messages.
  if (
    messageAccess &&
    !assignedInstructor &&
    legacyBooking &&
    typeof account.instructorId === 'string' &&
    typeof booking.instructorId === 'string' &&
    booking.instructorId.startsWith('course_') &&
    booking.status !== 'cancelled' &&
    booking.isDeleted !== true &&
    typeof booking.courseId === 'string' &&
    /^[A-Za-z0-9_-]+$/.test(booking.courseId)
  ) {
    const linkedCourse = await read(`courses/${booking.courseId}`);
    const roster = linkedCourse?.instructorRosterIds ?? linkedCourse?.instructorIds;
    assignedInstructor =
      !!linkedCourse &&
      isLiveCanonicalRecord(linkedCourse) &&
      Array.isArray(roster) &&
      roster.includes(account.instructorId);
  }
  let participantAccess: Promise<boolean> | undefined;
  const hasParticipantAccess = () =>
    (participantAccess ??= (async () => {
      if (!booking) return !!(await read(`course_chat_access/${uid}/courses/${path.threadId}`));
      if (legacyBooking) return booking.userId === uid;
      if (canonicalBooking) {
        const ids: unknown = booking.party.participantIds;
        if (Array.isArray(ids) && (messageAccess || ids.length <= 8)) {
          for (const id of ids.slice(0, 8)) {
            if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
            const guard = await read(`participant_management_active_owner/${id}`);
            if (guard?.accountId === uid) return true;
          }
        }
      }
      return false;
    })());
  // Keep the course-access dependency for existing read and media callers.
  if (
    admin ||
    (booking && assignedInstructor) ||
    (await hasParticipantAccess()) ||
    assignedInstructor
  ) {
    await onAuthorized?.(tx, {
      account: canonicalAccount,
      profile: account,
      assignedInstructor,
      hasParticipantAccess,
    });
    return path;
  }
  throw new HttpsError('permission-denied', 'Not a current chat participant');
}

/** Fresh authoritative reads on every media operation. No cached ACL or payer authority. */
export async function authorizeChatMedia(
  db: Firestore,
  uid: string,
  rawPath: unknown,
  observeRead?: (path: string) => void,
  onAuthorized?: (tx: Transaction, context: AuthorizedChatContext) => Promise<void>,
  token?: DecodedIdToken,
  messageAccess = false
) {
  const path = parseChatMediaPath(rawPath);
  const authorize = async (tx: Transaction) => {
    const read = async (name: string) => {
      observeRead?.(name);
      return (await tx.get(db.doc(name))).data();
    };
    return authorizeChatScope(tx, read, uid, path, token, messageAccess, onAuthorized);
  };
  return onAuthorized
    ? db.runTransaction(authorize)
    : db.runTransaction(authorize, { readOnly: true });
}

/**
 * Documents that parallel checks ask for at the same moment travel in one request, and a
 * document they share is read once. The transaction gives all of them the same snapshot.
 */
function batchedChatReader(
  db: Firestore,
  tx: Transaction
): (name: string) => Promise<ChatDocument> {
  const known = new Map<string, Promise<ChatDocument>>();
  let waiting: {
    name: string;
    resolve: (snapshot: ChatDocument) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const send = async () => {
    const batch = waiting;
    waiting = [];
    try {
      const snapshots = await tx.getAll(...batch.map(({ name }) => db.doc(name)));
      batch.forEach(({ resolve }, index) => resolve(snapshots[index]));
    } catch (error) {
      batch.forEach(({ reject }) => reject(error));
    }
  };
  return (name) => {
    let document = known.get(name);
    if (!document) {
      document = new Promise((resolve, reject) => {
        if (waiting.length === 0) setImmediate(() => void send());
        waiting.push({ name, resolve, reject });
      });
      known.set(name, document);
    }
    return document;
  };
}

/**
 * The message check of `authorizeChatMedia` for several chats at one moment. Returns the chats
 * that may be read; anything but a denial of a chat fails the whole check. `onRead` reports
 * every document the decision about a chat depends on.
 */
export async function authorizeChatThreads(
  db: Firestore,
  uid: string,
  threadIds: readonly string[],
  token: DecodedIdToken | undefined,
  onRead?: (threadId: string, document: ChatDocument) => void
): Promise<ReadonlySet<string>> {
  const paths = threadIds.map((id) => parseChatMediaPath(`chat/${id}/authorization`));
  return db.runTransaction(
    async (tx) => {
      const read = batchedChatReader(db, tx);
      const results = await Promise.allSettled(
        paths.map((path) =>
          authorizeChatScope(
            tx,
            async (name) => {
              const document = await read(name);
              onRead?.(path.threadId, document);
              return document.data();
            },
            uid,
            path,
            token,
            true
          )
        )
      );
      const allowed = new Set<string>();
      results.forEach((result) => {
        if (result.status === 'fulfilled') allowed.add(result.value.threadId);
        else if (!(
          result.reason instanceof HttpsError && result.reason.code === 'permission-denied'
        ))
          throw result.reason;
      });
      return allowed;
    },
    { readOnly: true }
  );
}

export function mediaSizeLimit(contentType: string) {
  if (/^image\//.test(contentType)) return 5 * 1024 * 1024;
  if (/^video\//.test(contentType)) return 50 * 1024 * 1024;
  throw new HttpsError('invalid-argument', 'Unsupported media format');
}
