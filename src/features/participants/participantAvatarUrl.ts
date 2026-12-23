/**
 * Resolve the image URL shown for a managed participant.
 * Self participants may temporarily fall back to legacy UserProfile.avatarUrl.
 */
export function resolveParticipantAvatarUrl(input: {
  readonly avatarUrl?: string;
  readonly authority: 'self' | 'parent_guardian';
  readonly legacySelfAvatarUrl?: string;
}): string | undefined {
  const canonical = input.avatarUrl?.trim();
  if (canonical) {
    return canonical;
  }
  if (input.authority === 'self') {
    const legacy = input.legacySelfAvatarUrl?.trim();
    return legacy || undefined;
  }
  return undefined;
}
