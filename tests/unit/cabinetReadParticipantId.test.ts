import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resolveSelfParticipantIdFromAccount } from '../../src/features/participant-progress/selfParticipantProgress';
import { useCabinetProgressParticipantSelectionStore } from '../../src/features/student-cabinet/cabinetProgressParticipantSelectionStore';
import { useCabinetReadParticipantId } from '../../src/features/student-cabinet/useCabinetReadParticipantId';

const accountId = 'account_read_ahead';
const self = resolveSelfParticipantIdFromAccount(accountId);

describe('Participant whose data the cabinet reads', () => {
  beforeEach(() => {
    useCabinetProgressParticipantSelectionStore.setState(
      useCabinetProgressParticipantSelectionStore.getInitialState(),
      true
    );
  });

  it('is the self Participant until the first selection, without selecting it', () => {
    const { result, rerender } = renderHook(({ account }) => useCabinetReadParticipantId(account), {
      initialProps: { account: undefined as string | undefined },
    });
    expect(result.current).toBeUndefined();
    rerender({ account: accountId });
    expect(self).toBeDefined();
    expect(result.current).toBe(self);
    expect(
      useCabinetProgressParticipantSelectionStore.getState().selectedParticipantId
    ).toBeUndefined();
  });

  it('follows the selection, and nobody is read when the list has nobody to select', () => {
    const { result } = renderHook(() => useCabinetReadParticipantId(accountId));
    act(() =>
      useCabinetProgressParticipantSelectionStore.setState({
        selectedParticipantId: 'participant_child',
        initialized: true,
      })
    );
    expect(result.current).toBe('participant_child');
    act(() =>
      useCabinetProgressParticipantSelectionStore.setState({ selectedParticipantId: undefined })
    );
    expect(result.current).toBeUndefined();
  });
});
