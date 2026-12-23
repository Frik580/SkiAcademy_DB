import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { connectEmulatorOnce } from './connectEmulatorOnce';
import { app } from './firebaseApp';

// Initialize with specific databaseId if required by config
export const db = getFirestore(app, import.meta.env.VITE_FIREBASE_DATABASE_ID || '(default)');

connectEmulatorOnce('firestore', ({ host, ports }) =>
  connectFirestoreEmulator(db, host, ports.firestore)
);

export {
  arrayUnion,
  arrayRemove,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  getDocs,
  where,
  addDoc,
  onSnapshot,
  limit,
  orderBy,
  runTransaction,
  writeBatch,
  startAfter,
  documentId,
  deleteField,
} from 'firebase/firestore';
