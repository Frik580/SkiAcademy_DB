import type { Firestore } from 'firebase-admin/firestore';
import {
  OUTBOX_DEAD_LETTER_PAGE_LIMIT,
  isLiveCanonicalRecord,
  parseStoredOutboxObligation,
  projectOutboxDeadLetter,
  type QueryOutboxDeadLetterReadModelResult,
} from '@ski-academy/shared-domain';

const OUTBOX_COLLECTION = 'domain_outbox';

export async function queryOutboxDeadLetterReadModel(
  firestore: Firestore
): Promise<QueryOutboxDeadLetterReadModelResult> {
  const snapshot = await firestore
    .collection(OUTBOX_COLLECTION)
    .where('delivery.status', '==', 'dead_letter')
    .orderBy('delivery.deadLetteredAt.seconds', 'desc')
    .limit(OUTBOX_DEAD_LETTER_PAGE_LIMIT)
    .get();

  const items = [];
  for (const doc of snapshot.docs) {
    if (!isLiveCanonicalRecord(doc.data())) continue;
    const parsed = parseStoredOutboxObligation(doc.data());
    if (!parsed) continue;
    const signal = projectOutboxDeadLetter(parsed);
    if (signal) items.push(signal);
  }

  return {
    scope: 'outbox_dead_letters',
    items,
  };
}
