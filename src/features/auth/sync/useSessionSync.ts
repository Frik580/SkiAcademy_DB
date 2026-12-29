import { useEffect } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../../../infrastructure/firebase';
import { useAuthStore } from '../authStore';
import { rememberSession } from '../sessionHint';
import { forgetReadyAccount } from '../../profile/readableAccount';

/** Owns Firebase Auth session state only. Profile data is synchronized separately. */
export const useSessionSync = () => {
  useEffect(() => {
    return onAuthStateChanged(auth, (firebaseUser) => {
      rememberSession(firebaseUser !== null);
      if (!firebaseUser) forgetReadyAccount();
      useAuthStore.getState().setFirebaseUser(firebaseUser);
      useAuthStore.getState().setAuthLoading(false);
    });
  }, []);
};
