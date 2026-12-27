import type { ClientCallableCapability } from '../../lib/canonical/canonicalCommandClient';
import type { ManagedParticipantOption } from '../lesson-bookings/lessonBookingContracts';
import { deriveExercisedCapabilityFromParticipants } from '../lesson-bookings/useLessonBookingCommands';

export {
  requiresExplicitParticipantSelection,
  resolveDefaultParticipantSelection,
  resolveEffectiveParticipantId,
  resolveEffectiveParticipantIds,
  resolveSelectedParticipantCommand,
  shouldShowParticipantPicker,
  toggleParticipantSelection,
} from '../participants/participantSelectionState';

/**
 * Capability for commands on an existing enrollment, taken from the account's actual
 * relation to the enrolled Participant. While that relation is not loaded the account's
 * own capability is sent; the server stays the authority and rejects a mismatch.
 */
export function resolveCourseEnrollmentClientExercisedCapability(
  participants: readonly Pick<ManagedParticipantOption, 'participantId' | 'authority'>[],
  participantId: string
): ClientCallableCapability {
  return deriveExercisedCapabilityFromParticipants(
    participants
      .filter((participant) => participant.participantId === participantId)
      .map((participant) => participant.authority)
  );
}
