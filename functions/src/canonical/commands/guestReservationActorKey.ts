import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

export const GUEST_RESERVATION_ACTIVE_LIMITS = {
  maxActiveLesson: 3,
  maxActiveCourse: 2,
} as const;

/** Verified staging https.onCall ingress supplies one platform XFF address.
 * Reject other shapes until their trust boundary is reviewed.
 */
export function deriveGuestReservationActorKey(
  forwardedFor: string | string[] | undefined,
  secret: string
): string | undefined {
  if (typeof forwardedFor !== 'string') return undefined;
  const hops = forwardedFor.split(',');
  if (hops.length !== 1) return undefined;
  const clientAddress = hops[0].trim();
  if (!isIP(clientAddress)) return undefined;
  const normalized =
    isIP(clientAddress) === 6
      ? new URL(`http://[${clientAddress}]/`).hostname.toLowerCase()
      : clientAddress;
  return createHmac('sha256', secret)
    .update('guest-reservation-admission:v1\0')
    .update(normalized)
    .digest('hex');
}
