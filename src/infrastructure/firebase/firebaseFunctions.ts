import { connectFunctionsEmulator, getFunctions } from 'firebase/functions';
import { connectEmulatorOnce } from './connectEmulatorOnce';
import { app } from './firebaseApp';

export const functions = getFunctions(
  app,
  import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1'
);

connectEmulatorOnce('functions', ({ host, ports }) =>
  connectFunctionsEmulator(functions, host, ports.functions)
);
