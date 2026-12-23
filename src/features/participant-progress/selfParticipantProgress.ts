import { selfParticipantIdFromAccountId } from '@ski-academy/shared-domain/canonical/deterministicIdentity';
import { AccountIdSchema } from '@ski-academy/shared-domain/canonical/identifiers';
import type { UserProfile } from '../../types';
import {
  applyParticipantProgressToProfile,
  emptyParticipantProgressView,
  type ParticipantProgressView,
} from './applyParticipantProgressToProfile';

export function resolveSelfParticipantIdFromAccount(accountId: string): string | undefined {
  const parsed = AccountIdSchema.safeParse(accountId);
  if (!parsed.success) return undefined;
  return selfParticipantIdFromAccountId(parsed.data);
}

export function overlaySelfParticipantProgress(
  profile: UserProfile,
  byId: Readonly<Record<string, ParticipantProgressView>>
): UserProfile {
  const selfId = resolveSelfParticipantIdFromAccount(profile.uid);
  if (!selfId) {
    return applyParticipantProgressToProfile(profile, undefined);
  }
  return applyParticipantProgressToProfile(
    profile,
    byId[selfId] ?? emptyParticipantProgressView(selfId)
  );
}
