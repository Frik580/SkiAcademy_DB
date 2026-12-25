import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { logger } from '../../shared/logger';
import { connectEmulatorOnce } from './connectEmulatorOnce';
import {
  assertFirebaseEnvironment,
  assertFirebaseTestEnvironment,
} from './firebaseEnvironmentGuard';
import { initializeWebAppCheck } from './webAppCheck';

const requiredEnvVars = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_APP_ID',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
];

const missingEnvVars = requiredEnvVars.filter((key) => !import.meta.env[key]);

if (missingEnvVars.length > 0) {
  logger.warn(
    `Missing required Firebase environment variables: ${missingEnvVars.join(', ')}. ` +
      `Using fallback configuration for preview.`
  );
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'demo-api-key',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || 'demo-app-id',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'demo.firebaseapp.com',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '123456789',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'demo-project',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'demo-project.appspot.com',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

assertFirebaseTestEnvironment({
  mode: import.meta.env.MODE,
  projectId: firebaseConfig.projectId,
  useEmulators: import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true',
});

if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
  assertFirebaseEnvironment({
    hostname: window.location.hostname,
    projectId: firebaseConfig.projectId,
    useEmulators: import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true',
  });
}

export const app = initializeApp(firebaseConfig);
// A constant of the build: without a site key the App Check SDK is not even downloaded.
if (import.meta.env.VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY) initializeWebAppCheck(app);

/**
 * The only Firebase part of the initial load. Firestore and Functions live in their own modules so
 * that the public page does not wait for them; each of them starts from this app, after App Check.
 */
export const auth = getAuth(app);

connectEmulatorOnce('auth', ({ host, ports }) =>
  connectAuthEmulator(auth, `http://${host}:${ports.auth}`, { disableWarnings: true })
);
