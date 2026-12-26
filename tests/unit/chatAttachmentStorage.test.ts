import { describe, expect, it } from 'vitest';
import { resolveBookingChatAttachmentStoragePath } from '../../src/features/chat/chatAttachmentStorage';

describe('booking chat attachment storage contract', () => {
  it('uses the LIVE chat prefix for ordinary bookings', () => {
    expect(
      resolveBookingChatAttachmentStoragePath(
        { id: 'booking_chat_01', chatId: 'booking_chat_01' },
        'photo.jpg'
      )
    ).toBe('chat/booking_chat_01/photo.jpg');
  });

  it('refuses to build a path for a TEST or malformed Booking', () => {
    for (const scope of [
      { dataScope: 'test', testSessionId: 'test_session_storage_a' },
      { dataScope: 'test' },
      { dataScope: 'live', testSessionId: 'test_session_storage_a' },
    ])
      expect(() =>
        resolveBookingChatAttachmentStoragePath({ id: 'booking_chat_01', ...scope }, 'photo.jpg')
      ).toThrow('MALFORMED_STORAGE_SCOPE');
  });
});
