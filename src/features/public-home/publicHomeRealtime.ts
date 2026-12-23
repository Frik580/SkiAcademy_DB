import { PUBLIC_HOME_PATH } from '@ski-academy/shared-domain';
import { db, doc, onSnapshot } from '../../infrastructure/firebase';

/** Realtime updates of the projection. A separate chunk: it brings the whole Firestore SDK. */
export function watchPublicHome(
  /** `undefined` means the server confirmed that the document does not exist. */
  onAnswer: (data: Record<string, unknown> | undefined) => void,
  onError: (code: string) => void
): () => void {
  return onSnapshot(
    doc(db, PUBLIC_HOME_PATH),
    { includeMetadataChanges: true },
    (snapshot) => {
      // An offline client reports a missing document from its empty cache.
      if (snapshot.metadata.fromCache) return;
      onAnswer(snapshot.exists() ? snapshot.data() : undefined);
    },
    (error) => onError((error as { code?: string }).code ?? 'error')
  );
}
