import type { Firestore } from 'firebase-admin/firestore';
import {
  participantBlockIdFromDirection,
  type InstructorId,
  type ParticipantBlock,
  type ParticipantId,
} from '@ski-academy/shared-domain';
import { participantBlockPath, parseParticipantBlock } from '../participantAccess/participantAccessStore';
import type { ReadModelRequestContext } from './readModelRequestContext';

/** Both directions of a block between one Participant and one Instructor. */
export function participantBlockIdsForPair(
  participantId: ParticipantId,
  instructorId: InstructorId
): readonly ParticipantBlock['participantBlockId'][] {
  return (['participant_manager', 'instructor'] as const).map((createdByKind) =>
    participantBlockIdFromDirection({ participantId, instructorId, createdByKind })
  );
}

export async function loadActiveParticipantBlocksForPair(
  firestore: Firestore,
  participantId: ParticipantId,
  instructorId: InstructorId,
  readContext?: ReadModelRequestContext
): Promise<readonly ParticipantBlock[]> {
  const blocks: ParticipantBlock[] = [];
  for (const blockId of participantBlockIdsForPair(participantId, instructorId)) {
    const snap = readContext
      ? await readContext.participantBlock(blockId)
      : await firestore.doc(participantBlockPath(blockId)).get();
    const block = parseParticipantBlock(snap.data() as Record<string, unknown> | undefined);
    if (
      block?.participantBlockId === blockId &&
      block.participantId === participantId &&
      block.instructorId === instructorId &&
      block.status === 'active'
    ) {
      blocks.push(block);
    }
  }
  return blocks;
}
