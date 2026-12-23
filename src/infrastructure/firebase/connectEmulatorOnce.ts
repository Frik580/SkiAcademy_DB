import { firebaseEmulatorConfig } from './firebaseEmulatorConfig';

type EmulatorService = 'auth' | 'firestore' | 'functions';

declare global {
  interface Window {
    __skiAcademyFirebaseEmulatorsConnected__?: Partial<Record<EmulatorService, true>>;
  }
}

/**
 * Called by the module that creates a service, before anything can use it. The mark survives module
 * reloads: the SDK rejects a second connection.
 */
export function connectEmulatorOnce(
  service: EmulatorService,
  connect: (config: typeof firebaseEmulatorConfig) => void
): void {
  if (!firebaseEmulatorConfig.useEmulators || typeof window === 'undefined') return;
  const connected = (window.__skiAcademyFirebaseEmulatorsConnected__ ??= {});
  if (connected[service]) return;
  connect(firebaseEmulatorConfig);
  connected[service] = true;
}
