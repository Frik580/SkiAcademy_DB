import { httpsCallable } from 'firebase/functions';
import { auth } from './firebaseApp';
import { functions } from './firebaseFunctions';
import { db, doc, getDoc } from './firestore';

export async function migratePreExistingProfile(
  newUid: string,
  email: string,
  customDisplayName?: string
): Promise<any | null> {
  const user = auth.currentUser;
  if (
    !user ||
    user.uid !== newUid ||
    !user.emailVerified ||
    user.email?.trim().toLowerCase() !== email.trim().toLowerCase()
  )
    return null;
  await user.getIdToken(true);
  const result = await httpsCallable<{ displayName?: string }, { claimed: boolean }>(
    functions,
    'claimGuestProfile'
  )(customDisplayName ? { displayName: customDisplayName } : {});
  if (!result.data.claimed) return null;
  const profile = await getDoc(doc(db, 'users', newUid));
  return profile.exists() ? profile.data() : null;
}
