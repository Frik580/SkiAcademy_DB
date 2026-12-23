import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  app: { name: 'app' },
  auth: { name: 'auth' },
  db: { name: 'db' },
  functions: { name: 'functions' },
  connectAuthEmulator: vi.fn(),
  connectFirestoreEmulator: vi.fn(),
  connectFunctionsEmulator: vi.fn(),
}));

vi.mock('firebase/app', () => ({ initializeApp: () => mocks.app }));
vi.mock('firebase/auth', () => ({
  getAuth: () => mocks.auth,
  connectAuthEmulator: mocks.connectAuthEmulator,
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getFirestore: () => mocks.db,
  connectFirestoreEmulator: mocks.connectFirestoreEmulator,
}));
vi.mock('firebase/functions', () => ({
  getFunctions: () => mocks.functions,
  connectFunctionsEmulator: mocks.connectFunctionsEmulator,
}));

const loadServices = async () => {
  await import('../../src/infrastructure/firebase/firebaseApp');
  await import('../../src/infrastructure/firebase/firestore');
  await import('../../src/infrastructure/firebase/firebaseFunctions');
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  delete window.__skiAcademyFirebaseEmulatorsConnected__;
});

describe('startup Firebase emulator setup', () => {
  it('preserves Auth/Firestore/Functions host and ports and connects only once', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'true');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'demo-emulator-setup');
    vi.stubEnv('VITE_FIREBASE_EMULATOR_HOST', ' localhost ');
    vi.stubEnv('VITE_FIREBASE_AUTH_EMULATOR_PORT', '9399');
    vi.stubEnv('VITE_FIREBASE_FIRESTORE_EMULATOR_PORT', '8180');
    vi.stubEnv('VITE_FIREBASE_FUNCTIONS_EMULATOR_PORT', '5101');
    await loadServices();
    expect(mocks.connectAuthEmulator).toHaveBeenCalledTimes(1);
    expect(mocks.connectAuthEmulator).toHaveBeenCalledWith(mocks.auth, 'http://localhost:9399', {
      disableWarnings: true,
    });
    expect(mocks.connectFirestoreEmulator).toHaveBeenCalledTimes(1);
    expect(mocks.connectFirestoreEmulator).toHaveBeenCalledWith(mocks.db, 'localhost', 8180);
    expect(mocks.connectFunctionsEmulator).toHaveBeenCalledTimes(1);
    expect(mocks.connectFunctionsEmulator).toHaveBeenCalledWith(mocks.functions, 'localhost', 5101);
    vi.resetModules();
    await loadServices();
    expect(mocks.connectAuthEmulator).toHaveBeenCalledTimes(1);
    expect(mocks.connectFirestoreEmulator).toHaveBeenCalledTimes(1);
    expect(mocks.connectFunctionsEmulator).toHaveBeenCalledTimes(1);
  });

  it('connects a service only when it is loaded', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'true');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'demo-emulator-setup');
    await import('../../src/infrastructure/firebase/firebaseApp');
    expect(mocks.connectAuthEmulator).toHaveBeenCalledTimes(1);
    expect(mocks.connectFirestoreEmulator).not.toHaveBeenCalled();
    expect(mocks.connectFunctionsEmulator).not.toHaveBeenCalled();
  });
});
