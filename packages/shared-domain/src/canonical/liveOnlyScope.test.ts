import { describe, expect, it } from 'vitest';
import {
  accountAvatarStoragePath,
  accountCommandActor,
  activeCourseEnrollmentGuardKey,
  AccountIdSchema,
  assertLiveCanonicalScope,
  assertLiveStorageOwner,
  assertOutboxDeliveryMayProceed,
  bookingChatStoragePath,
  CanonicalExecutionScopeSchema,
  courseCoverStoragePath,
  CourseIdSchema,
  decodeInstructorCourseAssignmentReadModelCursor,
  encodeInstructorCourseAssignmentReadModelCursor,
  expandUtcGuardBuckets,
  instructorAssetStoragePath,
  InstructorIdSchema,
  instructorLessonRevenuePath,
  isLiveCanonicalRecord,
  participantAvatarStoragePath,
  ParticipantIdSchema,
  resolveCommandIdempotencyIdentity,
  ResourceClaimIdentityInputSchema,
  resourceClaimGuardIdFromBucketIdentity,
  resourceClaimIdFromIdentity,
  type CommandEnvelope,
  type DomainOutboxObligation,
} from '../index';

const testSessionId = 'test_restored_session';
const malformed = [
  { dataScope: 'test' },
  { dataScope: 'test', testSessionId: '' },
  { dataScope: 'live', testSessionId },
  { testSessionId },
  { dataScope: null },
  { dataScope: 'unknown' },
];

describe('single LIVE scope', () => {
  it('accepts LIVE and unscoped legacy records', () => {
    for (const record of [{ dataScope: 'live' }, {}, { title: 'legacy' }]) {
      expect(assertLiveCanonicalScope(record)).toEqual({ dataScope: 'live' });
      expect(isLiveCanonicalRecord(record)).toBe(true);
    }
  });

  it('refuses a TEST record restored from a backup and never converts it', () => {
    const record = Object.freeze({ dataScope: 'test', testSessionId });
    expect(() => assertLiveCanonicalScope(record)).toThrow('CROSS_SCOPE_FORBIDDEN');
    expect(isLiveCanonicalRecord(record)).toBe(false);
    expect(CanonicalExecutionScopeSchema.safeParse(record).success).toBe(false);
  });

  it.each([...malformed, null, undefined, 'live', []])(
    'refuses the malformed scope %j',
    (record) => {
      expect(() => assertLiveCanonicalScope(record)).toThrow('MALFORMED_PERSISTED_SCOPE');
      expect(isLiveCanonicalRecord(record)).toBe(false);
    }
  );
});

/**
 * Values produced by the build before CA-ARCH-01 A5. A change here would repeat old
 * commands, miss existing resource locks or break the cursors of open pages.
 */
describe('LIVE identities frozen before CA-ARCH-01 A5', () => {
  const instructorId = InstructorIdSchema.parse('instructor_golden_01');
  const participantId = ParticipantIdSchema.parse('participant_golden_01');
  const courseId = CourseIdSchema.parse('course_golden_01');

  it('keeps idempotency identities', () => {
    const commandKey = '682a4f4b26e68ffee8ed8c64dee9f0953bbc513d4f3573253e0cf4f94ec6be7b';
    expect(
      resolveCommandIdempotencyIdentity({
        kind: 'create_confirmed_booking',
        context: {
          actor: accountCommandActor(AccountIdSchema.parse('account_golden_01')),
          exercisedCapability: 'account_owner',
          idempotencyKey: 'golden-key-01',
          correlationId: 'correlation_golden_01',
          source: 'client_callable',
        },
        intent: {
          bookingId: 'booking_golden_01',
          instructorId,
          participantIds: [participantId],
        },
      } as unknown as CommandEnvelope)
    ).toMatchObject({
      commandKey,
      fingerprint: '006f7e09800a174fc8074ad77660927a48bc4868ba587c08feef8739f80f620e',
      recordPath: `/command_idempotency/${commandKey}`,
    });
  });

  it('keeps resource claim, guard and enrollment keys', () => {
    const claim = ResourceClaimIdentityInputSchema.parse({
      strategyVersion: 'claim:v2',
      claimKind: 'participant_booking_occurrence',
      resourceKind: 'participant',
      resourceId: participantId,
      ownerKind: 'booking',
      ownerId: 'booking_golden_01',
      occurrenceId: 'occurrence_golden_01',
    });
    expect(resourceClaimIdFromIdentity(claim)).toBe(
      '73eb1c68e3743d00ff006368ea965e875ac083b91b67b211a09ef952c355283a'
    );
    const [bucket] = expandUtcGuardBuckets('instructor', instructorId, {
      startsAt: { seconds: 1768453200, nanoseconds: 0 },
      endsAt: { seconds: 1768456800, nanoseconds: 0 },
    });
    expect(bucket?.bucketKey).toBe(
      'd0c9755c1f0f3689b750dc46ff130832ec9c52f8b1be310dc3e3bd10db97ce09'
    );
    expect(resourceClaimGuardIdFromBucketIdentity(bucket!.bucketIdentity)).toBe(
      'a1d34358d41de4d1dbb849e5ccbdad373d65e46b35edf83688116e294b4d569a'
    );
    expect(activeCourseEnrollmentGuardKey(participantId, courseId)).toBe(
      'aceg_v2_live_21_participant_golden_01_16_course_golden_01'
    );
  });

  it('keeps the assignment cursor and the revenue path', () => {
    const cursor =
      'eyJpbnN0cnVjdG9ySWQiOiJpbnN0cnVjdG9yX2dvbGRlbl8wMSIsInJlYWRTY29wZSI6eyJkYXRhU2NvcGUiOiJsaXZlIn0sInJvc3RlciI6eyJleGhhdXN0ZWQiOmZhbHNlLCJ0aXRsZSI6IkNvdXJzZSIsImRvY3VtZW50SWQiOiJjb3Vyc2VfZ29sZGVuXzAxIn0sImRheXMiOnsiZXhoYXVzdGVkIjpmYWxzZX0sImxhc3RFbWl0dGVkIjp7InRpdGxlIjoiQ291cnNlIiwiY291cnNlSWQiOiJjb3Vyc2VfZ29sZGVuXzAxIn19';
    const decoded = decodeInstructorCourseAssignmentReadModelCursor(cursor);
    expect(decoded).toBeDefined();
    expect(encodeInstructorCourseAssignmentReadModelCursor(decoded!)).toBe(cursor);
    expect(instructorLessonRevenuePath(instructorId)).toBe(
      'instructor_lesson_revenue/live/instructors/instructor_golden_01'
    );
  });
});

describe('LIVE storage paths', () => {
  it('keeps the existing paths', () => {
    expect(bookingChatStoragePath('booking_1', 'photo.jpg')).toBe('chat/booking_1/photo.jpg');
    expect(participantAvatarStoragePath('participant_1')).toBe(
      'participant-avatars/participant_1/avatar.jpg'
    );
    expect(accountAvatarStoragePath('account_1')).toBe('avatars/account_1');
    expect(instructorAssetStoragePath('instructor_1')).toBe('instructors/instructor_1.jpg');
    expect(courseCoverStoragePath('course_1')).toBe('courses/course_1.webp');
  });

  it('refuses path traversal and foreign separators', () => {
    for (const name of ['../photo.jpg', 'a/b.jpg', '..', ''])
      expect(() => bookingChatStoragePath('booking_1', name)).toThrow('MALFORMED_STORAGE_SEGMENT');
    for (const build of [participantAvatarStoragePath, accountAvatarStoragePath])
      expect(() => build('../other')).toThrow('MALFORMED_STORAGE_SEGMENT');
  });

  it.each([{ dataScope: 'test', testSessionId }, ...malformed])(
    'refuses an upload for the owner %j',
    (owner) => {
      expect(() => assertLiveStorageOwner(owner)).toThrow('MALFORMED_STORAGE_SCOPE');
    }
  );
});

describe('outbox delivery', () => {
  const check = (scope: object, status = 'pending') =>
    assertOutboxDeliveryMayProceed({
      ...scope,
      delivery: { status },
    } as unknown as DomainOutboxObligation);

  it('delivers LIVE and legacy obligations only', () => {
    expect(() => check({ dataScope: 'live' })).not.toThrow();
    expect(() => check({})).not.toThrow();
    expect(() => check({ dataScope: 'test', testSessionId })).toThrow('SUPPRESSED');
    for (const scope of malformed) expect(() => check(scope)).toThrow('UNKNOWN_SCOPE');
  });

  it('never repeats a finished delivery', () => {
    expect(() => check({ dataScope: 'live' }, 'suppressed')).toThrow('SUPPRESSED');
    for (const status of ['delivered', 'dead_letter'])
      expect(() => check({ dataScope: 'live' }, status)).toThrow('FORBIDDEN');
  });
});
