import { useAuthStore } from '../../features/auth/authStore';
import { IdempotencyKeySchema } from '@ski-academy/shared-domain/canonical/commands/commandContext';
import { executeAuthenticatedCanonicalCommand } from './canonicalCommandClient';
import { mapCanonicalCommandResultError } from './mapCanonicalCommandError';

const SELF_PARTICIPANT_PROVISIONING_IDEMPOTENCY_KEY = IdempotencyKeySchema.parse(
  // v2: forces one post-deploy reconcile so historical UserProfile↔self Participant
  // identity drift is repaired; subsequent calls with this key remain cheap replays.
  'provision-self-participant-v2'
);

let current: { readonly session: string; readonly provisioning: Promise<void> } | undefined;

/**
 * Sends the command once per sign-in session: all callers share its result.
 * After a failure the next caller sends it again. The session is part of the key because
 * the command runs for whoever is signed in when it is sent, not for `accountId`.
 */
export function ensureCanonicalSelfParticipant(accountId: string): Promise<void> {
  const session = `${useAuthStore.getState().authGeneration}:${accountId}`;
  if (current?.session === session) return current.provisioning;
  const started = { session, provisioning: provisionSelfParticipant(accountId) };
  current = started;
  started.provisioning.catch(() => {
    if (current === started) current = undefined;
  });
  return started.provisioning;
}

async function provisionSelfParticipant(accountId: string): Promise<void> {
  const provisionResult = await executeAuthenticatedCanonicalCommand(accountId, {
    kind: 'provision_self_participant',
    intent: {},
    idempotencyKey: SELF_PARTICIPANT_PROVISIONING_IDEMPOTENCY_KEY,
    exercisedCapability: 'account_owner',
  });
  const provisionError = mapCanonicalCommandResultError(provisionResult);
  if (provisionError) throw provisionError;
}
