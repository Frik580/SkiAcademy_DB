import type { Firestore } from 'firebase-admin/firestore';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { requireAdministratorAccountSessionPolicy } from './administratorSession';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  isLiveCanonicalRecord,
  KaspiQrStoragePathSchema,
  ParticipantIdSchema,
} from '@ski-academy/shared-domain';
import { requireActiveAccount } from './activeAccount';
import { testSessionsRetiredHttpsError } from '../canonical/scope/retiredTestSessions';
import { loadTargetedAccountManagerAuthorization } from '../canonical/readModels/participantInstructorAccessReadModels';
import { createReadModelRequestContext } from '../canonical/readModels/readModelRequestContext';

function forbidden(): never {
  throw new HttpsError('permission-denied', 'Image access denied.');
}

export function protectedImagePath(value: unknown): string {
  const kaspiQr = KaspiQrStoragePathSchema.safeParse(value);
  if (kaspiQr.success) return kaspiQr.data;
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    !/^(participant-avatars\/[A-Za-z0-9_-]+\/avatar.jpg|(?:courses|instructors)\/[A-Za-z0-9_.-]+)$/.test(
      value
    ) ||
    value
      .split('/')
      .some((part) => part === '.' || part === '..' || !/^[A-Za-z0-9_.-]+$/.test(part))
  ) {
    throw new HttpsError('invalid-argument', 'Invalid protected image path.');
  }
  return value;
}

/**
 * Authorizes an image upload. LIVE images are read through their public Storage URL.
 * No signed/download-token URL is issued. Every request rechecks current authority.
 */
export async function authorizeProtectedImageUpload(
  db: Firestore,
  uid: string,
  rawPath: unknown,
  requestedSession: unknown,
  token: DecodedIdToken | undefined
): Promise<string> {
  // Never ignore the session of an old tab: its LIVE-path upload was meant for TEST.
  if (requestedSession !== undefined) throw testSessionsRetiredHttpsError();
  const path = protectedImagePath(rawPath);
  const read = async (name: string) => (await db.doc(name).get()).data();
  const profile = await read(`users/${uid}`);
  const account = requireActiveAccount(uid, profile);
  // ADR-0012: a former TEST Account is refused by its own record.
  if (!isLiveCanonicalRecord(profile)) forbidden();
  const [folder, subjectId] = path.split('/');
  if (folder === 'participant-avatars') {
    const ownership = await loadTargetedAccountManagerAuthorization(
      db,
      account.accountId,
      ParticipantIdSchema.parse(subjectId),
      createReadModelRequestContext(db)
    );
    if (!ownership.allowed) forbidden();
    return path;
  }
  if (profile?.role !== 'admin') forbidden();
  if (folder === 'kaspi-qr' && subjectId !== uid) forbidden();
  requireAdministratorAccountSessionPolicy(profile, token);
  if (folder !== 'kaspi-qr') {
    const id = subjectId.replace(/\.(jpg|jpeg|png|webp)$/i, '');
    const subject = await read(`${folder}/${id}`);
    if (subject && !isLiveCanonicalRecord(subject)) forbidden();
  }
  return path;
}
