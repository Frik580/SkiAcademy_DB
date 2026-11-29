import { IdempotencyKeySchema } from '@ski-academy/shared-domain/canonical/commands/commandContext';
import { executeAuthenticatedCanonicalCommand } from './canonicalCommandClient';
import { mapCanonicalCommandResultError } from './mapCanonicalCommandError';

const SELF_PARTICIPANT_PROVISIONING_IDEMPOTENCY_KEY = IdempotencyKeySchema.parse(
  // v2: forces one post-deploy reconcile so historical UserProfile↔self Participant
  // identity drift is repaired; subsequent calls with this key remain cheap replays.
  'provision-self-participant-v2'
);

export async function ensureCanonicalSelfParticipant(accountId: string): Promise<void> {
  const provisionResult = await executeAuthenticatedCanonicalCommand(accountId, {
    kind: 'provision_self_participant',
    intent: {},
    idempotencyKey: SELF_PARTICIPANT_PROVISIONING_IDEMPOTENCY_KEY,
    exercisedCapability: 'account_owner',
  });
  const provisionError = mapCanonicalCommandResultError(provisionResult);
  if (provisionError) throw provisionError;
}
