import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commandSuccessResult, CorrelationIdSchema } from '@ski-academy/shared-domain';
import { ensureCanonicalSelfParticipant } from '../../src/lib/canonical/canonicalAccountProvisioningClient';
import { executeAuthenticatedCanonicalCommand } from '../../src/lib/canonical/canonicalCommandClient';

vi.mock('../../src/lib/canonical/canonicalCommandClient', () => ({
  executeAuthenticatedCanonicalCommand: vi.fn(),
}));

describe('Account bootstrap after Starter Credit retirement', () => {
  const execute = vi.mocked(executeAuthenticatedCanonicalCommand);

  beforeEach(() => {
    execute.mockReset();
    execute.mockResolvedValue(
      commandSuccessResult(
        'provision_self_participant',
        CorrelationIdSchema.parse('account-bootstrap-credit-retirement')
      )
    );
  });

  it('only provisions the self Participant on initial and repeated bootstrap', async () => {
    await ensureCanonicalSelfParticipant('account-new');
    await ensureCanonicalSelfParticipant('account-new');

    expect(execute.mock.calls).toEqual([
      [
        'account-new',
        {
          kind: 'provision_self_participant',
          intent: {},
          idempotencyKey: 'provision-self-participant-v2',
          exercisedCapability: 'account_owner',
        },
      ],
      [
        'account-new',
        {
          kind: 'provision_self_participant',
          intent: {},
          idempotencyKey: 'provision-self-participant-v2',
          exercisedCapability: 'account_owner',
        },
      ],
    ]);
  });

  it('reuses the self Participant idempotency key after a temporary failure', async () => {
    const unavailable = new Error('Temporary callable failure');
    execute.mockRejectedValueOnce(unavailable);
    await expect(ensureCanonicalSelfParticipant('account-new')).rejects.toBe(unavailable);
    await expect(ensureCanonicalSelfParticipant('account-new')).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.lastCall).toEqual(execute.mock.calls[0]);
    expect(execute.mock.lastCall?.[1]).toMatchObject({
      kind: 'provision_self_participant',
      idempotencyKey: 'provision-self-participant-v2',
    });
  });
});
