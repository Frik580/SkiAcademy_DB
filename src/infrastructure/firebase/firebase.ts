/**
 * Everything Firebase in one import, for code that is loaded on demand. Rollup keeps only the used
 * modules (see `moduleSideEffects` in vite.config.ts), so importing `auth` does not bring Firestore.
 */
export { app, auth } from './firebaseApp';
export { functions } from './firebaseFunctions';
export * from './firestore';
export { googleProvider } from './googleProvider';
export * from './errorReporting';
export { migratePreExistingProfile } from './profileClaim';
export { OperationType } from '../../types';
