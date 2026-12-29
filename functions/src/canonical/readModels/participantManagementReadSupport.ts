import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { parseParticipant } from '../participantAccess/participantAccessStore';
import type { ReadModelRequestContext } from './readModelRequestContext';

/**
 * Loads the management record of every managed Participant in one batch. It decides nothing:
 * callers take each record from the request context and judge it separately. The number of
 * records is limited by the request schema.
 */
export async function loadParticipantManagementsOf(
  readContext: ReadModelRequestContext,
  participantSnapshots: readonly DocumentSnapshot[]
): Promise<void> {
  await readContext.loadParticipantManagements(
    participantSnapshots.flatMap((snapshot) => {
      const participant = parseParticipant(snapshot.data() as Record<string, unknown> | undefined);
      return participant?.management.kind === 'managed'
        ? [participant.management.participantManagementId]
        : [];
    })
  );
}
