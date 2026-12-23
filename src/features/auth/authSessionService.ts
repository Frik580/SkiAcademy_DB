import { signOut, type User } from 'firebase/auth';
import { auth } from '../../infrastructure/firebase';

/** The part of the auth service every page needs; sign-in forms load `authService` on demand. */
export async function signOutService(): Promise<void> {
  await signOut(auth);
}

export function getCurrentAuthenticatedUser(): User | null {
  return auth.currentUser;
}
