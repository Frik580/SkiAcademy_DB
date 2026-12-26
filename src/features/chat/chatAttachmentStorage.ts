import {
  assertLiveStorageOwner,
  bookingChatStoragePath,
} from '@ski-academy/shared-domain/canonical/storagePaths';

export function resolveBookingChatAttachmentStoragePath(
  booking: {
    readonly id?: string;
    readonly chatId?: string;
    readonly dataScope?: unknown;
    readonly testSessionId?: unknown;
  },
  fileName: string
): string {
  const threadId = booking.chatId || booking.id;
  if (!threadId) {
    throw new Error('MISSING_CHAT_THREAD');
  }
  assertLiveStorageOwner(booking);
  return bookingChatStoragePath(threadId, fileName);
}
