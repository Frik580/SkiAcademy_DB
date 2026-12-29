import { resolveSelfParticipantIdFromAccount } from '../participant-progress/selfParticipantProgress';
import { useCabinetProgressParticipantSelectionStore } from './cabinetProgressParticipantSelectionStore';

/**
 * Participant whose data is read. Until the managed list has made the first selection it is the
 * self Participant, whose id follows from the Account: the usual first selection, so its reads do
 * not wait for the list. Never use it to show or change anything: that takes the selection itself.
 */
export function useCabinetReadParticipantId(accountId: string | undefined): string | undefined {
  const selectedParticipantId = useCabinetProgressParticipantSelectionStore(
    (state) => state.selectedParticipantId
  );
  const initialized = useCabinetProgressParticipantSelectionStore((state) => state.initialized);
  if (selectedParticipantId || initialized || !accountId) return selectedParticipantId;
  return resolveSelfParticipantIdFromAccount(accountId);
}
