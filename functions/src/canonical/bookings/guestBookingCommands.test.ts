import { DEFAULT_LESSON_LEVELS } from '@ski-academy/shared-domain';
import { describe, expect, it } from 'vitest';
import {
  AccountIdSchema,
  AggregateRevisionSchema,
  AdministrativeAvailabilityBlockIdSchema,
  AccountSchema,
  BookingIdSchema,
  CourseDayIdSchema,
  CourseIdSchema,
  CorrelationIdSchema,
  GUEST_ACTION_TOKEN_VERSION,
  GUEST_ACTION_NONCE_TRANSPORT_KEY,
  GUEST_ACTION_SIGNATURE_TRANSPORT_KEY,
  InstructorIdSchema,
  ParticipantIdSchema,
  SystemActorIdSchema,
  activityLogIdFromCommandId,
  accountCommandActor,
  guestCommandActor,
  guestParticipantTransportMetadataFromProfile,
  guestSubjectIdFromBookingId,
  paymentIdFromBookingId,
  resolveCommandIdempotencyIdentity,
  timestampFromDate,
  WalletSchema,
  systemCommandActor,
  resolveRefundDestination,
  signGuestActionCredential,
  PaymentSchema,
  BookingSchema,
  type Booking,
  type CommandEnvelope,
  type Payment,
  type GuestBookingActionCredential,
  ParticipantSchema,
  LessonBookingReadModelSchema,
} from '@ski-academy/shared-domain';
import { createAuthoritativeCommandClock } from '../commands/commandClock';
import { createProductionCanonicalCommands } from '../commands/canonicalCommands';
import {
  createInMemoryCanonicalTransactionExecutor,
  type CanonicalTransactionExecutor,
} from '../transactions';
import { queryLessonBookingReadModels } from '../readModels/lessonBookingReadModels';

const correlationId = CorrelationIdSchema.parse('correlation_guest_cmd_01');
const instructorId = InstructorIdSchema.parse('instructor_guest_cmd_01');
const participantId = ParticipantIdSchema.parse('participant_guest_cmd_01');
const bookingId = BookingIdSchema.parse('booking_guest_cmd_01');
const paymentId = paymentIdFromBookingId(bookingId);
const guestSubjectId = guestSubjectIdFromBookingId(bookingId);
const adminAccountId = AccountIdSchema.parse('account_guest_admin_01');
const linkAccountId = AccountIdSchema.parse('account_guest_link_01');
const tokenSecret = 'guest-command-test-secret-01';
const privateCreateKey = 'create-guest-private:39ae19d3fda24338999ceeacfc4ebdf2';
const decidedAt = timestampFromDate(new Date('2026-01-01T10:00:00.000Z'));

function environment(at = '2026-01-01T10:00:00.000Z') {
  return { clock: createAuthoritativeCommandClock(new Date(at)) };
}

function seedInstructor() {
  return {
    id: instructorId,
    name: 'Guest Coach',
    pricePerHourKZT: 12_000,
    isAvailable: true,
  };
}

function seedGuestParticipant() {
  return {
    participantId,
    displayName: 'Guest Participant',
    age: { kind: 'age_years', years: 25 },
    skillLevel: 'beginner',
    discipline: 'ski',
    management: { kind: 'unmanaged_guest' },
    lifecycle: { status: 'active' },
    revision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
    audit: {
      createdByCommandId: 'command_seed_participant',
      lastChangedByCommandId: 'command_seed_participant',
      correlationId,
    },
  };
}

function seedAccount(accountId: string) {
  return {
    accountId,
    lifecycle: { status: 'active' },
    revision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
    audit: {
      createdByCommandId: 'command_seed_account',
      lastChangedByCommandId: 'command_seed_account',
      correlationId,
    },
  };
}

function baseFixture(extra: Record<string, unknown> = {}) {
  return {
    [`instructors/${instructorId}`]: seedInstructor(),
    [`users/${adminAccountId}`]: seedAccount(adminAccountId),
    [`users/${linkAccountId}`]: seedAccount(linkAccountId),
    ...extra,
  };
}

function guestParticipantTransport() {
  return {
    ...guestParticipantTransportMetadataFromProfile({
      displayName: 'Guest Participant',
      skillLevel: 'beginner',
      discipline: 'ski',
      ageYears: 25,
    }),
    guest_contact_phone: '+7 701 123 45 67',
    guest_contact_email: 'guest@example.com',
  };
}

function guestCreateEnvelope(
  overrides: Partial<CommandEnvelope<'create_guest_booking_request'>> = {}
): CommandEnvelope<'create_guest_booking_request'> {
  return {
    kind: 'create_guest_booking_request',
    context: {
      actor: guestCommandActor(guestSubjectId),
      exercisedCapability: 'guest',
      idempotencyKey: privateCreateKey,
      correlationId,
      source: 'guest_callable',
      calendarInput: {
        localDate: '2026-01-15',
        localTime: '09:00',
        durationMinutes: 60,
      },
      timezone: 'Asia/Almaty',
      transportMetadata: guestParticipantTransport(),
      ...overrides.context,
    },
    intent: {
      bookingId,
      instructorId,
      participantIds: [participantId],
    },
    ...overrides,
  };
}

function fixtureWithoutParticipant(extra: Record<string, unknown> = {}) {
  return baseFixture(extra);
}

async function authorizedReuseFixture() {
  const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
  const commands = runCommands(executor);
  const originalBookingId = BookingIdSchema.parse('booking_guest_origin_01');
  const envelope = guestCreateEnvelope();
  const result = await commands.execute({
    ...envelope,
    context: {
      ...envelope.context,
      actor: guestCommandActor(guestSubjectIdFromBookingId(originalBookingId)),
      calendarInput: { ...envelope.context.calendarInput!, localTime: '11:00' },
    },
    intent: { ...envelope.intent, bookingId: originalBookingId },
  });
  const credential = result.status === 'success'
    ? result.payload?.guestActionCredential.linkCredential
    : undefined;
  if (!credential) throw new Error('Originating lesson fixture did not return a link credential.');
  return {
    executor,
    commands,
    request: {
      ...envelope,
      intent: { ...envelope.intent, guestParticipantProof: { bookingId: originalBookingId, credential } },
    },
  };
}

function runCommands(
  executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
  at = '2026-01-01T10:00:00.000Z'
) {
  return createProductionCanonicalCommands(environment(at), executor, {
    guestActionTokenSecret: tokenSecret,
  });
}

async function incompleteGuestFixture() {
  const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
  const envelope = guestCreateEnvelope();
  const transportMetadata = { ...envelope.context.transportMetadata };
  delete transportMetadata.participant_age_years;
  delete transportMetadata.participant_skill_level;
  const result = await runCommands(executor).execute({
    ...envelope,
    context: { ...envelope.context, transportMetadata },
  });
  if (result.status !== 'success' || !result.payload?.guestActionCredential)
    throw new Error('Creation failed');
  return { executor, credential: result.payload.guestActionCredential };
}

function completeProfileEnvelope(
  credential: GuestBookingActionCredential
): CommandEnvelope<'complete_guest_participant_profile'> {
  const profile = credential.profileCompletionCredential!;
  return {
    kind: 'complete_guest_participant_profile',
    context: {
      actor: guestCommandActor(guestSubjectId),
      exercisedCapability: 'guest',
      source: 'guest_callable',
      idempotencyKey: 'complete-guest-profile-01',
      correlationId,
      expectedRevision: AggregateRevisionSchema.parse(1),
      transportMetadata: {
        [GUEST_ACTION_NONCE_TRANSPORT_KEY]: profile.nonce,
        [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: profile.signature,
        guest_profile_expires_at: JSON.stringify(profile.expiresAt),
      },
    },
    intent: { bookingId, ageYears: 32, skillLevel: 'intermediate' },
  };
}

function fixtureFirestore(executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>) {
  return {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const data = executor.snapshot().docs.get(`${name}/${id}`)?.data;
          return { exists: data !== undefined, data: () => data };
        },
      }),
      where: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
    }),
  } as unknown as import('firebase-admin/firestore').Firestore;
}

describe('guest lesson profile completion canonical security', () => {
  it.each([
    {},
    { startDate: '2026-02-01', endDate: '2026-04-15' },
    { startDate: '2025-12-01', endDate: '2026-01-14' },
  ])(
    'rejects guest creation with season %j without admission counters, claims or other writes',
    async (season) => {
      const executor = createInMemoryCanonicalTransactionExecutor(
        fixtureWithoutParticipant({ 'resort_data/config': { season } })
      );
      const before = executor.snapshot();
      expect(await runCommands(executor).execute(guestCreateEnvelope())).toMatchObject({
        status: 'error',
        error: { details: { field: 'bookingSeason' } },
      });
      expect(executor.snapshot()).toEqual(before);
    }
  );

  it('rejects guest creation outside resort operating hours without writes', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(
      fixtureWithoutParticipant({ 'resort_data/config': { operatingHours: { opensAt: '20:00', closesAt: '21:00' } } })
    );
    const before = executor.snapshot();
    expect(await runCommands(executor).execute(guestCreateEnvelope())).toMatchObject({
      status: 'error', error: { details: { field: 'resortOperatingHours', reason: 'conflict' } },
    });
    expect(executor.snapshot()).toEqual(before);
  });

  it('allows guest creation on a configured season boundary', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(
      fixtureWithoutParticipant({
        'resort_data/config': { season: { startDate: '2026-01-15', endDate: '2026-01-15' } },
      })
    );
    expect((await runCommands(executor).execute(guestCreateEnvelope())).status).toBe('success');
  });

  it('does not grant profile or link authority when an existing guest is reused with proof', async () => {
    const { executor, commands, request } = await authorizedReuseFixture();
    const created = await commands.execute(request);
    expect(created.status).toBe('success');
    if (created.status !== 'success') throw new Error('Creation failed');
    const credential = created.payload!.guestActionCredential;
    expect(credential.profileCompletionCredential).toBeUndefined();
    expect(credential.linkCredential).toBeUndefined();
    const read = await queryLessonBookingReadModels(
      fixtureFirestore(executor),
      {
        scope: 'guest_single',
        bookingId,
        guestStatusNonce: credential.statusCredential!.nonce,
        guestStatusSignature: credential.statusCredential!.signature,
        guestStatusExpiresAt: credential.statusCredential!.expiresAt,
      },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T10:30:00.000Z') }
    );
    expect(read.items[0]).not.toHaveProperty('guestParticipantProfile');
    // Profile completion remains bound to the Booking that created the Participant.
    const nonce = 'guest_profile_attack_nonce';
    const forged = {
      ...credential,
      profileCompletionCredential: {
        nonce,
        expiresAt: credential.statusCredential!.expiresAt,
        signature: signGuestActionCredential(tokenSecret, {
          version: GUEST_ACTION_TOKEN_VERSION,
          subjectKind: 'booking',
          bookingId,
          guestSubjectId,
          purpose: 'complete_guest_participant_profile',
          nonce,
          expiresAt: credential.statusCredential!.expiresAt,
        }),
      },
    };
    const before = executor.snapshot().docs.get(`participants/${participantId}`)?.data;
    expect(await runCommands(executor).execute(completeProfileEnvelope(forged))).toMatchObject({
      status: 'error',
      error: { code: 'forbidden' },
    });
    expect(executor.snapshot().docs.get(`participants/${participantId}`)?.data).toEqual(before);
  });

  it('keeps the signed original completion expiry after the lesson schedule changes', async () => {
    const { executor, credential } = await incompleteGuestFixture();
    const docs = Object.fromEntries(
      [...executor.snapshot().docs].map(([path, document]) => [path, document.data])
    );
    const booking = BookingSchema.parse(docs[`bookings/${bookingId}`]);
    docs[`bookings/${bookingId}`] = BookingSchema.parse({
      ...booking,
      occurrence: {
        ...booking.occurrence,
        scheduleRevision: 2,
        interval: {
          startsAt: timestampFromDate(new Date('2026-01-16T04:00:00.000Z')),
          endsAt: timestampFromDate(new Date('2026-01-16T06:00:00.000Z')),
        },
      },
    });
    const moved = createInMemoryCanonicalTransactionExecutor(docs);
    expect((await runCommands(moved).execute(completeProfileEnvelope(credential))).status).toBe(
      'success'
    );
    const expired = createInMemoryCanonicalTransactionExecutor(docs);
    expect(
      await runCommands(expired, '2026-01-15T05:00:00.000Z').execute(
        completeProfileEnvelope(credential)
      )
    ).toMatchObject({ status: 'error', error: { code: 'unauthorized' } });
  });

  it('rejects tampering with the signed completion expiry', async () => {
    const { executor, credential } = await incompleteGuestFixture();
    const envelope = completeProfileEnvelope(credential);
    expect(
      await runCommands(executor).execute({
        ...envelope,
        context: {
          ...envelope.context,
          transportMetadata: {
            ...envelope.context.transportMetadata,
            guest_profile_expires_at: JSON.stringify(timestampFromDate(new Date('2027-01-01'))),
          },
        },
      })
    ).toMatchObject({ status: 'error', error: { code: 'unauthorized' } });
  });
  it('projects unknown profile, completes it with audit/revision, and replays exactly once', async () => {
    const { executor, credential } = await incompleteGuestFixture();
    const read = () =>
      queryLessonBookingReadModels(
        fixtureFirestore(executor),
        {
          scope: 'guest_single',
          bookingId,
          guestStatusNonce: credential.statusCredential!.nonce,
          guestStatusSignature: credential.statusCredential!.signature,
          guestStatusExpiresAt: credential.statusCredential!.expiresAt,
        },
        { guestActionSecret: tokenSecret, now: new Date('2026-01-01T10:30:00.000Z') }
      );
    const before = (await read()).items[0]!;
    expect(LessonBookingReadModelSchema.parse(before)).toMatchObject({ bookingId });
    expect(before.guestParticipantProfile).toMatchObject({
      age: { kind: 'unknown' },
      revision: 1,
      discipline: 'ski',
    });
    expect(before.guestParticipantProfile).not.toHaveProperty('skillLevel');
    const commands = runCommands(executor);
    const envelope = completeProfileEnvelope(credential);
    const first = await commands.execute(envelope);
    expect(first.status).toBe('success');
    expect(await commands.execute(envelope)).toEqual(first);
    const participant = ParticipantSchema.parse(
      executor.snapshot().docs.get(`participants/${participantId}`)?.data
    );
    expect(participant).toMatchObject({
      age: { kind: 'age_years', years: 32 },
      skillLevel: 'intermediate',
      revision: 2,
    });
    expect(participant.audit.lastChangedByCommandId).toBe(
      resolveCommandIdempotencyIdentity(envelope).commandKey
    );
    const after = (await read()).items[0]!;
    expect(after.guestParticipantProfile).toMatchObject({
      age: { kind: 'age_years', years: 32 },
      skillLevel: 'intermediate',
      revision: 2,
    });
    expect(after.revision).toBe(before.revision);
    expect(after.guestPaymentSummary).toEqual(before.guestPaymentSummary);
    expect(
      await commands.execute({ ...envelope, intent: { ...envelope.intent, ageYears: 33 } })
    ).toMatchObject({ status: 'error', error: { code: 'idempotency_conflict' } });
    expect(
      await commands.execute({
        ...envelope,
        context: { ...envelope.context, idempotencyKey: 'different-attempt' },
      })
    ).toMatchObject({ status: 'error', error: { code: 'stale_version' } });
  });

  it.each([
    'invalid',
    'cancel',
    'status',
    'other-booking',
    'wrong-subject',
    'expired',
    'missing-revision',
  ] as const)('rejects %s completion authority without mutating Participant', async (failure) => {
    const { executor, credential } = await incompleteGuestFixture();
    const envelope = completeProfileEnvelope(credential);
    let context = envelope.context;
    let at = '2026-01-01T10:00:00.000Z';
    if (failure === 'expired') at = '2026-01-15T05:00:00.000Z';
    if (failure === 'invalid')
      context = {
        ...envelope.context,
        transportMetadata: {
          ...envelope.context.transportMetadata,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: 'a'.repeat(64),
        },
      };
    if (failure === 'cancel' || failure === 'status') {
      const wrong = failure === 'cancel' ? credential : credential.statusCredential!;
      context = {
        ...envelope.context,
        transportMetadata: {
          ...envelope.context.transportMetadata,
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: wrong.nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: wrong.signature,
        },
      };
    }
    if (failure === 'other-booking') {
      context = {
        ...envelope.context,
        transportMetadata: {
          ...envelope.context.transportMetadata,
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: credential.profileCompletionCredential!.nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: signGuestActionCredential(tokenSecret, {
            version: GUEST_ACTION_TOKEN_VERSION,
            subjectKind: 'booking',
            bookingId: BookingIdSchema.parse('booking_other'),
            guestSubjectId: guestSubjectIdFromBookingId(BookingIdSchema.parse('booking_other')),
            purpose: 'complete_guest_participant_profile',
            expiresAt: credential.profileCompletionCredential!.expiresAt,
            nonce: credential.profileCompletionCredential!.nonce,
          }),
        },
      };
    }
    if (failure === 'wrong-subject')
      context = {
        ...envelope.context,
        actor: guestCommandActor(
          guestSubjectIdFromBookingId(BookingIdSchema.parse('booking_other'))
        ),
      };
    if (failure === 'missing-revision')
      context = { ...envelope.context, expectedRevision: undefined };
    const before = executor.snapshot().docs.get(`participants/${participantId}`)?.data;
    expect((await runCommands(executor, at).execute({ ...envelope, context })).status).toBe(
      'error'
    );
    expect(executor.snapshot().docs.get(`participants/${participantId}`)?.data).toEqual(before);
  });

  it.each(['managed', 'cancelled', 'linked', 'foreign-party'] as const)(
    'rejects a %s target',
    async (failure) => {
      const { executor, credential } = await incompleteGuestFixture();
      const docs = Object.fromEntries(
        [...executor.snapshot().docs].map(([path, document]) => [path, document.data])
      );
      const participant = docs[`participants/${participantId}`]!;
      const booking = docs[`bookings/${bookingId}`]!;
      if (failure === 'managed')
        docs[`participants/${participantId}`] = ParticipantSchema.parse({
          ...participant,
          age: { kind: 'age_years', years: 20 },
          skillLevel: 'advanced',
          management: { kind: 'managed', participantManagementId: 'management_guest' },
        });
      if (failure === 'cancelled')
        docs[`bookings/${bookingId}`] = {
          ...booking,
          lifecycle: { status: 'cancelled', reasonCode: 'guest_cancelled', cancelledAt: decidedAt },
        };
      if (failure === 'linked')
        docs[`bookings/${bookingId}`] = {
          ...booking,
          attribution: {
            bookingOrigin: 'guest',
            bookedBy: { kind: 'account', accountId: linkAccountId },
          },
        };
      if (failure === 'foreign-party')
        docs[`bookings/${bookingId}`] = {
          ...booking,
          party: { kind: 'individual', participantIds: ['missing_participant'] },
          occurrence: {
            ...BookingSchema.parse(booking).occurrence,
            serviceParty: { participantIds: ['missing_participant'] },
          },
        };
      const modified = createInMemoryCanonicalTransactionExecutor(docs);
      expect(
        (await runCommands(modified).execute(completeProfileEnvelope(credential))).status
      ).toBe('error');
      expect(modified.snapshot().docs.get(`participants/${participantId}`)?.data).toEqual(
        docs[`participants/${participantId}`]
      );
    }
  );
});

describe('create_guest_booking_request command', () => {
  it.each(['participant_age_years', 'participant_skill_level', 'both'])(
    'provisions incomplete unmanaged guests when %s is absent, without fake defaults',
    async (missing) => {
      const envelope = guestCreateEnvelope();
      const transportMetadata = { ...envelope.context.transportMetadata };
      if (missing !== 'participant_skill_level') delete transportMetadata.participant_age_years;
      if (missing !== 'participant_age_years') delete transportMetadata.participant_skill_level;
      const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
      expect(
        (
          await runCommands(executor).execute({
            ...envelope,
            context: { ...envelope.context, transportMetadata },
          })
        ).status
      ).toBe('success');
      const participant = ParticipantSchema.parse(
        executor.snapshot().docs.get(`participants/${participantId}`)?.data
      );
      expect(participant.age).toEqual(
        missing === 'participant_skill_level'
          ? { kind: 'age_years', years: 25 }
          : { kind: 'unknown' }
      );
      expect(participant.skillLevel).toBe(
        missing === 'participant_age_years' ? 'beginner' : undefined
      );
      expect(
        ParticipantSchema.safeParse({
          ...participant,
          management: { kind: 'managed', participantManagementId: 'management_guest' },
        }).success
      ).toBe(false);
    }
  );

  it.each([undefined, 'skate'])(
    'rejects missing/invalid discipline (%s) before provisioning',
    async (discipline) => {
      const envelope = guestCreateEnvelope();
      const transportMetadata = { ...envelope.context.transportMetadata };
      if (discipline === undefined) delete transportMetadata.participant_discipline;
      else transportMetadata.participant_discipline = discipline;
      const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
      expect(
        await runCommands(executor).execute({
          ...envelope,
          context: { ...envelope.context, transportMetadata },
        })
      ).toMatchObject({ status: 'error', error: { code: 'validation' } });
      expect(executor.snapshot().docs.has(`participants/${participantId}`)).toBe(false);
    }
  );
  it('keeps guest creation single-participant at the guest boundary', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const commands = runCommands(executor);
    const anotherGuestParticipantId = ParticipantIdSchema.parse('participant_guest_cmd_02');
    const result = await commands.execute(
      guestCreateEnvelope({
        intent: {
          bookingId,
          instructorId,
          participantIds: [participantId, anotherGuestParticipantId],
        },
      })
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.error.code).toBe('validation');
    expect(executor.snapshot().docs.has(`bookings/${bookingId}`)).toBe(false);
    expect(executor.snapshot().docs.has(`payments/${paymentId}`)).toBe(false);
  });

  it('creates a pending guest booking with payment and claims', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const commands = runCommands(executor);
    const result = await commands.execute(guestCreateEnvelope());
    expect(result.status).toBe('success');

    const snapshot = executor.snapshot();
    const booking = snapshot.docs.get(`bookings/${bookingId}`)?.data;
    expect(booking?.attribution).toEqual({
      bookingOrigin: 'guest',
      bookedBy: { kind: 'guest', guestSubjectId },
    });
    expect(booking?.lifecycle.status).toBe('pending');
    expect(booking?.lifecycle.reservationExpiresAt).toBeDefined();
    expect(snapshot.docs.has(`payments/${paymentId}`)).toBe(true);
    expect(snapshot.docs.has(`users/${guestSubjectId}/wallet/state`)).toBe(false);
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('resource_claims/')).length
    ).toBe(2);
    expect(result.payload?.guestActionCredential).toMatchObject({
      bookingId,
      guestSubjectId,
    });
    expect(result.payload?.guestActionCredential?.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(result.payload?.guestActionCredential?.signature).toMatch(/^[0-9a-fA-F]{64}$/);
    expect(result.payload?.guestActionCredential?.statusCredential?.signature).toMatch(
      /^[0-9a-fA-F]{64}$/
    );
  });

  it.each(['ski', 'snowboard'] as const)(
    'provisions an unmanaged %s guest participant with actual profile data atomically',
    async (discipline) => {
      const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
      const commands = runCommands(executor);
      const envelope = guestCreateEnvelope();
      const result = await commands.execute({
        ...envelope,
        context: {
          ...envelope.context,
          transportMetadata: {
            ...guestParticipantTransport(),
            ...guestParticipantTransportMetadataFromProfile({
              displayName: 'Guest Child',
              discipline,
              skillLevel: 'intermediate',
              ageYears: 12,
            }),
          },
        },
      });
      expect(result.status).toBe('success');

      const participant = executor.snapshot().docs.get(`participants/${participantId}`)?.data;
      expect(participant?.management).toEqual({ kind: 'unmanaged_guest' });
      expect(participant).toMatchObject({
        displayName: 'Guest Child',
        discipline,
        skillLevel: 'intermediate',
        age: { kind: 'age_years', years: 12 },
      });
      expect(participant?.initialManagementEligibleAccountId).toBeUndefined();
      expect(
        executor.snapshot().docs.get(`guest_contacts/booking_${bookingId}`)?.data
      ).toMatchObject({
        subject: { kind: 'booking', bookingId },
        phone: '+77011234567',
        email: 'guest@example.com',
      });
    }
  );

  it('stores per-lesson difficulty and notes without changing guest Participant.skillLevel', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const commands = runCommands(executor);
    const result = await commands.execute(
      guestCreateEnvelope({
        intent: {
          bookingId,
          instructorId,
          participantIds: [participantId],
          discipline: 'snowboard',
          difficulty: 'freeride',
          notes: 'First time off-piste',
        },
      })
    );
    expect(result.status).toBe('success');
    const snapshot = executor.snapshot();
    const booking = snapshot.docs.get(`bookings/${bookingId}`)?.data;
    const participant = snapshot.docs.get(`participants/${participantId}`)?.data;
    expect(booking?.discipline).toBe('snowboard');
    expect(participant?.discipline).toBe('ski');
    expect(booking?.difficulty).toBe('freeride');
    expect(booking?.notes).toBe('First time off-piste');
    expect(participant?.skillLevel).toBe('beginner');
  });

  it('does not overwrite an existing guest Participant.skillLevel from booking difficulty', async () => {
    const { executor, commands, request } = await authorizedReuseFixture();
    const result = await commands.execute({
      ...request,
      intent: { ...request.intent, difficulty: 'advanced' },
    });
    expect(result.status).toBe('success');
    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data?.difficulty).toBe('advanced');
    expect(snapshot.docs.get(`participants/${participantId}`)?.data?.skillLevel).toBe('beginner');
  });

  it('rejects guest Participant reuse without authoritative proof before any write', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture({
      [`participants/${participantId}`]: seedGuestParticipant(),
    }));
    const before = executor.snapshot();
    expect(await runCommands(executor).execute(guestCreateEnvelope())).toMatchObject({
      status: 'error',
      error: { code: 'unauthorized' },
    });
    expect(executor.snapshot()).toEqual(before);
  });

  it('rejects a Participant proof that belongs to a different Booking before any write', async () => {
    const { executor, commands, request } = await authorizedReuseFixture();
    const before = executor.snapshot();
    expect(await commands.execute({
      ...request,
      intent: {
        ...request.intent,
        guestParticipantProof: { ...request.intent.guestParticipantProof, bookingId },
      },
    })).toMatchObject({ status: 'error', error: { code: 'unauthorized' } });
    expect(executor.snapshot()).toEqual(before);
  });

  it('replays without duplicates and returns the stored credential', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const commands = runCommands(executor);
    const envelope = guestCreateEnvelope();
    const first = await commands.execute(envelope);
    const second = await commands.execute(envelope);
    expect(first.status).toBe('success');
    expect(second.status).toBe('success');
    expect(second.payload?.guestActionCredential).toEqual(first.payload?.guestActionCredential);

    const snapshot = executor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)).toBeDefined();
    expect(snapshot.docs.get(`participants/${participantId}`)).toBeDefined();
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('guest_contacts/'))
    ).toHaveLength(1);
    expect(
      [...snapshot.docs.keys()].filter((path) => path.startsWith('activity_logs/')).length
    ).toBe(1);
  });

  it('withholds saved credentials if the Booking no longer exists', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const envelope = guestCreateEnvelope();
    expect(await runCommands(executor).execute(envelope)).toMatchObject({ status: 'success' });
    const fixture = Object.fromEntries(
      [...executor.snapshot().docs.entries()]
        .filter(([path]) => path !== `bookings/${bookingId}`)
        .map(([path, document]) => [path, document.data])
    );
    const replayExecutor = createInMemoryCanonicalTransactionExecutor(fixture);
    const before = replayExecutor.snapshot();
    expect(await runCommands(replayExecutor).execute(envelope)).toMatchObject({
      status: 'error',
      error: { code: 'unauthorized' },
    });
    expect(replayExecutor.snapshot()).toEqual(before);
  });

  it.each(['legacy key', 'expired credential', 'rotated signing key'] as const)(
    'withholds the saved guest credential on replay with a %s without a duplicate booking',
    async (caseName) => {
      const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
      const envelope = guestCreateEnvelope();
      const request = caseName === 'legacy key' ? {
        ...envelope,
        context: { ...envelope.context, idempotencyKey: 'legacy-guest-create-key' },
      } : envelope;
      expect(await runCommands(executor).execute(request)).toMatchObject({ status: 'success' });
      const before = executor.snapshot();
      const replayClock = caseName === 'expired credential' ? '2026-01-16T10:00:00.000Z' : undefined;
      const commands = createProductionCanonicalCommands(environment(replayClock), executor, {
        guestActionTokenSecret: caseName === 'rotated signing key' ? 'rotated-guest-secret' : tokenSecret,
      });
      expect(await commands.execute(request)).toMatchObject({
        status: 'error',
        error: { code: 'unauthorized' },
      });
      expect(executor.snapshot()).toEqual(before);
    }
  );

  it('rejects provisioning without guest participant transport metadata', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const commands = runCommands(executor);
    const result = await commands.execute(
      guestCreateEnvelope({
        context: {
          actor: guestCommandActor(guestSubjectId),
          exercisedCapability: 'guest',
          idempotencyKey: 'guest-create-missing-transport',
          correlationId,
          source: 'guest_callable',
          calendarInput: {
            localDate: '2026-01-15',
            localTime: '09:00',
            durationMinutes: 60,
          },
          timezone: 'Asia/Almaty',
        },
      })
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('validation');
    }
    expect(executor.snapshot().docs.has(`participants/${participantId}`)).toBe(false);
  });

  it('fails fast when guest action token secret is not configured', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const commands = createProductionCanonicalCommands(environment(), executor, {});
    const result = await commands.execute(guestCreateEnvelope());
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('unavailable');
      expect(result.error.details).toEqual({ field: 'guestActionTokenSecret', reason: 'required' });
    }
  });

  it('rejects guest lesson status credential when guest action secret is unavailable', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const commands = runCommands(executor);
    const createResult = await commands.execute(
      guestCreateEnvelope({
        context: { ...guestCreateEnvelope().context, idempotencyKey: 'guest-read-01' },
      })
    );
    expect(createResult.status).toBe('success');
    const credential = createResult.payload?.guestActionCredential;
    expect(credential).toBeDefined();
    expect(credential?.statusCredential).toBeDefined();

    const snapshot = executor.snapshot();
    const booking = snapshot.docs.get(`bookings/${bookingId}`)?.data;
    const instructor = snapshot.docs.get(`instructors/${instructorId}`)?.data;
    const participant = snapshot.docs.get(`participants/${participantId}`)?.data;

    const firestore = {
      collection: (name: string) => ({
        doc: (id: string) => ({
          get: async () => {
            const path = `${name}/${id}`;
            const data = executor.snapshot().docs.get(path)?.data;
            return {
              exists: data !== undefined,
              data: () => data,
            };
          },
        }),
        where: () => ({
          limit: () => ({
            get: async () => ({ docs: [] }),
          }),
        }),
      }),
    } as unknown as import('firebase-admin/firestore').Firestore;

    const authorized = await queryLessonBookingReadModels(
      firestore,
      {
        scope: 'guest_single',
        bookingId,
        guestActionNonce: credential!.nonce,
        guestActionSignature: credential!.signature,
      },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T10:30:00.000Z') }
    );
    expect(authorized.items).toHaveLength(1);
    expect(authorized.items[0]?.bookingId).toBe(bookingId);
    expect(authorized.items[0]?.guestPaymentSummary).toEqual({
      currency: 'KZT',
      price: 12_000,
      outstandingAmount: 12_000,
      paymentSatisfied: false,
      unpaidCancellationEligible: true,
    });

    const wrongSubject = await queryLessonBookingReadModels(
      firestore,
      {
        scope: 'guest_single',
        bookingId: BookingIdSchema.parse('booking_guest_cmd_other'),
        guestActionNonce: credential!.nonce,
        guestActionSignature: credential!.signature,
      },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T10:30:00.000Z') }
    );
    expect(wrongSubject.items).toHaveLength(0);

    const statusInput = {
      scope: 'guest_single' as const,
      bookingId,
      guestStatusNonce: credential!.statusCredential!.nonce,
      guestStatusSignature: credential!.statusCredential!.signature,
      guestStatusExpiresAt: credential!.statusCredential!.expiresAt,
    };
    const emptyKeyStatusSignature = signGuestActionCredential('', {
      version: GUEST_ACTION_TOKEN_VERSION,
      subjectKind: 'booking',
      bookingId,
      guestSubjectId,
      purpose: 'read_reservation_status',
      expiresAt: statusInput.guestStatusExpiresAt,
      nonce: statusInput.guestStatusNonce,
    });
    for (const guestActionSecret of [undefined, '', '   ']) {
      const emptyKeyStatusRead = await queryLessonBookingReadModels(
        firestore,
        {
          ...statusInput,
          guestStatusSignature: emptyKeyStatusSignature,
        },
        { guestActionSecret, now: new Date('2026-01-01T10:30:00.000Z') }
      );
      expect(emptyKeyStatusRead.items).toHaveLength(0);
    }
    const oldCredentialRead = await queryLessonBookingReadModels(firestore, statusInput, {
      guestActionSecret: undefined,
      now: new Date('2026-01-01T10:30:00.000Z'),
    });
    expect(oldCredentialRead.items).toHaveLength(0);

    const afterHold = await queryLessonBookingReadModels(firestore, statusInput, {
      guestActionSecret: tokenSecret,
      now: new Date('2026-01-01T12:30:00.000Z'),
    });
    expect(afterHold.items).toHaveLength(1);
    const wrongStatusSignature = await queryLessonBookingReadModels(
      firestore,
      { ...statusInput, guestStatusSignature: 'a'.repeat(64) },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T10:30:00.000Z') }
    );
    expect(wrongStatusSignature.items).toHaveLength(0);
    const wrongStatusSubject = await queryLessonBookingReadModels(
      firestore,
      {
        ...statusInput,
        bookingId: BookingIdSchema.parse('booking_guest_cmd_other'),
      },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T12:30:00.000Z') }
    );
    expect(wrongStatusSubject.items).toHaveLength(0);

    const expired = await queryLessonBookingReadModels(
      firestore,
      {
        scope: 'guest_single',
        bookingId,
        guestActionNonce: credential!.nonce,
        guestActionSignature: credential!.signature,
      },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T12:30:00.000Z') }
    );
    expect(expired.items).toHaveLength(0);

    const full = await runCommands(executor, '2026-01-01T10:45:00.000Z').execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-read-full-payment',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        amount: 12_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-read-full',
      },
    });
    expect(full.status).toBe('success');
    const confirmedWithOriginalCredential = await queryLessonBookingReadModels(
      firestore,
      {
        scope: 'guest_single',
        bookingId,
        guestActionNonce: credential!.nonce,
        guestActionSignature: credential!.signature,
      },
      { guestActionSecret: tokenSecret, now: new Date('2026-01-01T10:50:00.000Z') }
    );
    expect(confirmedWithOriginalCredential.items[0]?.lifecycle.status).toBe('confirmed');
    const confirmedRead = await queryLessonBookingReadModels(firestore, statusInput, {
      guestActionSecret: tokenSecret,
      now: new Date('2026-01-01T12:30:00.000Z'),
    });
    expect(confirmedRead.items[0]?.lifecycle.status).toBe('confirmed');
    expect(confirmedRead.items[0]?.guestPaymentSummary?.paymentSatisfied).toBe(true);
    expect(confirmedRead.items[0]?.guestPaymentSummary?.unpaidCancellationEligible).toBe(false);

    expect(booking).toBeDefined();
    expect(instructor).toBeDefined();
    expect(participant).toBeDefined();
  });
});

describe('confirm_guest_booking command', () => {
  async function seedPending(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>
  ) {
    const commands = runCommands(executor);
    await commands.execute(guestCreateEnvelope());
  }

  it('rejects manual confirmation while required Payment is unpaid', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);
    const commands = runCommands(executor);
    const result = await commands.execute({
      kind: 'confirm_guest_booking',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-confirm-01',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    });
    expect(result.status).toBe('error');
    const booking = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data;
    expect(booking?.lifecycle?.status).toBe('pending');
    expect(booking?.attribution.bookingOrigin).toBe('guest');
  });

  it('binds direct confirmation to the requested Booking and its deterministic Payment', async () => {
    const seedExecutor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(seedExecutor);
    const docs = Object.fromEntries(
      [...seedExecutor.snapshot().docs.entries()].map(([path, document]) => [path, document.data])
    );
    const requestedBookingPath = `bookings/${bookingId}`;
    const requestedBooking = docs[requestedBookingPath]!;
    const originalPayment = docs[`payments/${paymentId}`]!;
    const foreignBookingId = BookingIdSchema.parse('booking_guest_cmd_foreign');
    const foreignPaymentId = paymentIdFromBookingId(foreignBookingId);

    docs[requestedBookingPath] = { ...requestedBooking, paymentId: foreignPaymentId };
    docs[`bookings/${foreignBookingId}`] = {
      ...requestedBooking,
      bookingId: foreignBookingId,
      paymentId: foreignPaymentId,
    };
    docs[`payments/${foreignPaymentId}`] = {
      ...originalPayment,
      paymentId: foreignPaymentId,
      subjectId: foreignBookingId,
      paidAmount: 12_000,
      retainedAmount: 12_000,
      settledAmount: 12_000,
      outstandingAmount: 0,
      paymentStatus: 'paid',
    };

    const executor = createInMemoryCanonicalTransactionExecutor(docs);
    const result = await runCommands(executor).execute({
      kind: 'confirm_guest_booking',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-confirm-subject-mismatch',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    });

    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('validation');
    expect(executor.snapshot().docs.get(requestedBookingPath)?.data.lifecycle.status).toBe(
      'pending'
    );
    expect(
      executor.snapshot().docs.get(`bookings/${foreignBookingId}`)?.data.lifecycle.status
    ).toBe('pending');
  });

  it('keeps partial Payment pending and confirms atomically when fully funded', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);

    const partial = await runCommands(executor).execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-payment-partial-01',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        amount: 5_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-payment-partial-ref',
      },
    });
    expect(partial.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data?.lifecycle.status).toBe(
      'pending'
    );

    const fullEnvelope: CommandEnvelope<'record_provider_payment_event'> = {
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-payment-full-01',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(2),
      },
      intent: {
        paymentId,
        amount: 7_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-payment-full-ref',
      },
    };
    const full = await runCommands(executor).execute(fullEnvelope);
    expect(full.status).toBe('success');
    const confirmed = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data;
    expect(confirmed?.lifecycle.status).toBe('confirmed');
    expect(confirmed?.revision).toBe(2);
    expect(confirmed?.occurrence.serviceParty.frozenAt).toBeDefined();

    const replay = await runCommands(executor).execute(fullEnvelope);
    expect(replay.status).toBe('success');
    const replayed = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data;
    expect(replayed?.revision).toBe(2);
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data?.paidAmount).toBe(12_000);
  });

  function mutationFingerprint(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>
  ) {
    const snapshot = executor.snapshot();
    return structuredClone({
      payment: snapshot.docs.get(`payments/${paymentId}`)?.data,
      booking: snapshot.docs.get(`bookings/${bookingId}`)?.data,
      monetaryEventCount: [...snapshot.docs.keys()].filter((path) =>
        path.startsWith('monetary_events/')
      ).length,
      activityLogCount: [...snapshot.docs.keys()].filter((path) =>
        path.startsWith('activity_logs/')
      ).length,
    });
  }

  function cashEnvelope(input: {
    readonly amount: number;
    readonly key: string;
    readonly expectedRevision?: number;
  }): CommandEnvelope<'record_provider_payment_event'> {
    return {
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: input.key,
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(input.expectedRevision ?? 1),
      },
      intent: {
        paymentId,
        amount: input.amount,
        sourceKind: 'cash',
        manualReference: input.key,
      },
    };
  }

  it('rejects orphan Booking partial cash without mutating Payment, events, audit, or creating a Booking', async () => {
    const orphanPayment = PaymentSchema.parse({
      paymentId,
      subjectType: 'booking',
      subjectId: bookingId,
      currency: 'KZT',
      originalPrice: 30_000,
      price: 30_000,
      paidAmount: 0,
      refundedAmount: 0,
      retainedAmount: 0,
      settledAmount: 0,
      writtenOffAmount: 0,
      outstandingAmount: 30_000,
      paymentStatus: 'unpaid',
      incrementalRequirements: [],
      revision: 1,
      eventRevision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
    });
    const executor = createInMemoryCanonicalTransactionExecutor({
      ...baseFixture(),
      [`payments/${paymentId}`]: orphanPayment,
    });
    const before = mutationFingerprint(executor);
    const result = await runCommands(executor).execute(
      cashEnvelope({ amount: 10_000, key: 'guest-cash-orphan-partial' })
    );
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('validation');
    expect(result.status === 'error' ? result.error.details : undefined).toEqual({
      field: 'paymentId',
      reason: 'conflict',
    });
    expect(mutationFingerprint(executor)).toEqual(before);
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 0,
      outstandingAmount: 30_000,
      revision: 1,
      eventRevision: 1,
    });
    expect(executor.snapshot().docs.has(`bookings/${bookingId}`)).toBe(false);
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('monetary_events/'))
    ).toHaveLength(0);
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('activity_logs/'))
    ).toHaveLength(0);
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('domain_outbox/'))
    ).toHaveLength(0);
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('command_idempotency/'))
    ).toHaveLength(0);
  });

  it('records non-guest Booking provider payment without applying guest eligibility', async () => {
    const nonGuestBooking = BookingSchema.parse({
      bookingId,
      attribution: {
        bookingOrigin: 'admin',
        bookedBy: { kind: 'account', accountId: adminAccountId },
      },
      party: {
        kind: 'individual',
        participantIds: [participantId],
      },
      occurrence: {
        occurrenceId: 'occurrence_guest_nonguest_01',
        instructorId,
        interval: {
          startsAt: timestampFromDate(new Date('2026-01-15T04:00:00.000Z')),
          endsAt: timestampFromDate(new Date('2026-01-15T05:00:00.000Z')),
        },
        timeZone: 'Asia/Almaty',
        scheduleRevision: 1,
        serviceParty: { participantIds: [participantId] },
      },
      lifecycle: { status: 'confirmed' },
      paymentId,
      payerAccountId: adminAccountId,
      revision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
      audit: {
        createdByCommandId: 'command_seed_nonguest_booking',
        lastChangedByCommandId: 'command_seed_nonguest_booking',
        correlationId,
      },
    });
    const payment = PaymentSchema.parse({
      paymentId,
      subjectType: 'booking',
      subjectId: bookingId,
      currency: 'KZT',
      originalPrice: 30_000,
      price: 30_000,
      paidAmount: 0,
      refundedAmount: 0,
      retainedAmount: 0,
      settledAmount: 0,
      writtenOffAmount: 0,
      outstandingAmount: 30_000,
      paymentStatus: 'unpaid',
      incrementalRequirements: [],
      revision: 1,
      eventRevision: 1,
      createdAt: decidedAt,
      updatedAt: decidedAt,
    });
    const executor = createInMemoryCanonicalTransactionExecutor({
      ...baseFixture(),
      [`bookings/${bookingId}`]: nonGuestBooking,
      [`payments/${paymentId}`]: payment,
    });
    const result = await runCommands(executor).execute(
      cashEnvelope({ amount: 10_000, key: 'guest-cash-nonguest-partial' })
    );
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 10_000,
      outstandingAmount: 20_000,
      paymentStatus: 'partially_paid',
    });
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data?.lifecycle.status).toBe(
      'confirmed'
    );
  });

  it('rejects expired partial guest cash without mutating Payment, Booking, events, or audit', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);
    const before = mutationFingerprint(executor);
    const result = await runCommands(executor, '2026-01-01T11:01:00.000Z').execute(
      cashEnvelope({ amount: 5_000, key: 'guest-cash-expired-partial' })
    );
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(mutationFingerprint(executor)).toEqual(before);
  });

  it('rejects started partial guest cash without mutating Payment, Booking, events, or audit', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);
    const booking = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data as {
      occurrence: { interval: Record<string, unknown> };
      lifecycle: Record<string, unknown>;
    };
    booking.lifecycle = {
      status: 'pending',
      reservationExpiresAt: timestampFromDate(new Date('2026-01-02T10:00:00.000Z')),
    };
    booking.occurrence.interval = {
      ...booking.occurrence.interval,
      startsAt: timestampFromDate(new Date('2026-01-01T09:00:00.000Z')),
      endsAt: timestampFromDate(new Date('2026-01-01T10:00:00.000Z')),
    };
    const before = mutationFingerprint(executor);
    const result = await runCommands(executor, '2026-01-01T10:30:00.000Z').execute(
      cashEnvelope({ amount: 5_000, key: 'guest-cash-started-partial' })
    );
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(mutationFingerprint(executor)).toEqual(before);
  });

  it('rejects terminal partial guest cash without mutating Payment, Booking, events, or audit', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);
    expect(
      (
        await runCommands(executor, '2026-01-01T11:01:00.000Z').execute({
          kind: 'expire_guest_reservation',
          context: {
            actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_partial')),
            exercisedCapability: 'system',
            idempotencyKey: 'guest-cash-terminal-expire',
            correlationId,
            source: 'scheduler',
            expectedRevision: AggregateRevisionSchema.parse(1),
          },
          intent: { bookingId },
        })
      ).status
    ).toBe('success');
    const before = mutationFingerprint(executor);
    const result = await runCommands(executor, '2026-01-01T11:02:00.000Z').execute(
      cashEnvelope({ amount: 5_000, key: 'guest-cash-terminal-partial' })
    );
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(mutationFingerprint(executor)).toEqual(before);
  });

  it('records valid partial guest cash without confirming the Booking', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);
    const result = await runCommands(executor).execute(
      cashEnvelope({ amount: 5_000, key: 'guest-cash-valid-partial' })
    );
    expect(result.status).toBe('success');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 5_000,
      outstandingAmount: 7_000,
      paymentStatus: 'partially_paid',
    });
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data?.lifecycle.status).toBe(
      'pending'
    );
  });

  it('records valid full guest cash atomically with Booking confirmation and remains idempotent', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(executor);
    const envelope = cashEnvelope({ amount: 12_000, key: 'guest-cash-valid-full' });
    expect((await runCommands(executor).execute(envelope)).status).toBe('success');
    expect((await runCommands(executor).execute(envelope)).status).toBe('success');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 12_000,
      outstandingAmount: 0,
      paymentStatus: 'paid',
      revision: 2,
    });
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data?.lifecycle.status).toBe(
      'confirmed'
    );
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('monetary_events/'))
    ).toHaveLength(1);
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('activity_logs/'))
    ).toHaveLength(2);
  });

  it('clears a stale confirmation plan when a transaction retry observes terminal lifecycle', async () => {
    const seedExecutor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await seedPending(seedExecutor);
    const seedDocs = Object.fromEntries(
      [...seedExecutor.snapshot().docs.entries()].map(([path, document]) => [path, document.data])
    );
    const booking = seedDocs[`bookings/${bookingId}`]!;
    const payment = seedDocs[`payments/${paymentId}`]!;
    const wallet = WalletSchema.parse({
      accountId: adminAccountId,
      currency: 'KZT',
      balance: 0,
      revision: 1,
      eventRevision: 0,
      createdAt: decidedAt,
      updatedAt: decidedAt,
    });

    const firstAttempt = createInMemoryCanonicalTransactionExecutor({
      ...seedDocs,
      [`payments/${paymentId}`]: {
        ...payment,
        paidAmount: 10_000,
        retainedAmount: 10_000,
        settledAmount: 10_000,
        outstandingAmount: 2_000,
        paymentStatus: 'partially_paid',
      },
      [`users/${adminAccountId}/wallet/state`]: wallet,
    });
    const retryAttempt = createInMemoryCanonicalTransactionExecutor({
      ...seedDocs,
      [`bookings/${bookingId}`]: {
        ...booking,
        lifecycle: {
          status: 'completed',
          completedAt: decidedAt,
        },
        revision: 2,
      },
      [`payments/${paymentId}`]: {
        ...payment,
        paidAmount: 12_000,
        retainedAmount: 12_000,
        settledAmount: 12_000,
        outstandingAmount: 0,
        paymentStatus: 'paid',
      },
      [`users/${adminAccountId}/wallet/state`]: wallet,
    });
    let firstInvocation = true;
    const retryExecutor: CanonicalTransactionExecutor & {
      snapshot: typeof retryAttempt.snapshot;
    } = {
      snapshot: () => retryAttempt.snapshot(),
      async runAtomic(input) {
        if (firstInvocation) {
          firstInvocation = false;
          try {
            await firstAttempt.runAtomic({
              ...input,
              run: async (session) => {
                await input.run(session);
                throw new Error('TRANSACTION_ABORTED');
              },
            });
          } catch (error) {
            if (!(error instanceof Error) || error.message !== 'TRANSACTION_ABORTED') throw error;
          }
        }
        return retryAttempt.runAtomic(input);
      },
    };

    const result = await createProductionCanonicalCommands(
      environment('2026-01-01T10:30:00.000Z'),
      retryExecutor,
      { guestActionTokenSecret: tokenSecret }
    ).execute({
      kind: 'adjust_service_price',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-price-retry-clears-confirmation',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        newPrice: 10_000,
        walletAccountId: adminAccountId,
        reasonExplanation: 'Retry observes terminal guest booking',
      },
    });

    expect(result.status).toBe('success');
    const snapshot = retryExecutor.snapshot();
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe('completed');
    expect(snapshot.docs.get(`bookings/${bookingId}`)?.data.revision).toBe(2);
    const log = snapshot.docs.get(
      `activity_logs/${activityLogIdFromCommandId(
        resolveCommandIdempotencyIdentity({
          kind: 'adjust_service_price',
          context: {
            actor: accountCommandActor(adminAccountId),
            exercisedCapability: 'administrator',
            idempotencyKey: 'guest-price-retry-clears-confirmation',
            correlationId,
            source: 'admin_callable',
            expectedRevision: AggregateRevisionSchema.parse(1),
          },
          intent: {
            paymentId,
            newPrice: 10_000,
            walletAccountId: adminAccountId,
            reasonExplanation: 'Retry observes terminal guest booking',
          },
        }).commandKey
      )}`
    )?.data;
    expect(log?.effects).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'booking_lifecycle_changed' })])
    );
  });
});

describe('expire_guest_reservation command', () => {
  it('cancels expired pending guest bookings and releases claims', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const createCommands = runCommands(executor, '2026-01-01T10:00:00.000Z');
    await createCommands.execute(guestCreateEnvelope());

    const expireCommands = runCommands(executor, '2026-01-01T11:30:00.000Z');
    const envelope: CommandEnvelope<'expire_guest_reservation'> = {
      kind: 'expire_guest_reservation',
      context: {
        actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_01')),
        exercisedCapability: 'system',
        idempotencyKey: 'guest-expire-01',
        correlationId,
        source: 'scheduler',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    };
    const result = await expireCommands.execute(envelope);
    expect(result.status).toBe('success');
    expect((await expireCommands.execute(envelope)).status).toBe('success');
    const booking = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data;
    expect(booking?.lifecycle.status).toBe('cancelled');
    expect(booking?.lifecycle.reasonCode).toBe('reservation_expired');
    const claims = [...executor.snapshot().docs.entries()].filter(([path]) =>
      path.startsWith('resource_claims/')
    );
    expect(claims.every(([, doc]) => doc.data.lifecycle?.status === 'released')).toBe(true);
  });

  it('rejects a late full settlement after expiry without mutating Payment', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await runCommands(executor, '2026-01-01T10:00:00.000Z').execute(guestCreateEnvelope());
    await runCommands(executor, '2026-01-01T11:30:00.000Z').execute({
      kind: 'expire_guest_reservation',
      context: {
        actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_late_payment')),
        exercisedCapability: 'system',
        idempotencyKey: 'guest-expire-before-payment',
        correlationId,
        source: 'scheduler',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    });

    const result = await runCommands(executor, '2026-01-01T11:31:00.000Z').execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-late-payment-after-expiry',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        amount: 12_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-late-payment-after-expiry-ref',
      },
    });

    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 0,
      settledAmount: 0,
      outstandingAmount: 12_000,
      revision: 1,
    });
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'cancelled'
    );
  });

  it('leaves the Booking unchanged before the deadline and expires at the inclusive boundary', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await runCommands(executor, '2026-01-01T10:00:00.000Z').execute(guestCreateEnvelope());

    const beforeDeadline = await runCommands(executor, '2026-01-01T10:59:59.000Z').execute({
      kind: 'expire_guest_reservation',
      context: {
        actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_before')),
        exercisedCapability: 'system',
        idempotencyKey: 'guest-expire-before-deadline',
        correlationId,
        source: 'scheduler',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    });
    expect(beforeDeadline.status).toBe('error');
    expect(beforeDeadline.status === 'error' ? beforeDeadline.error.code : '').toBe(
      'invalid_transition'
    );
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'pending'
    );

    const atDeadline = await runCommands(executor, '2026-01-01T11:00:00.000Z').execute({
      kind: 'expire_guest_reservation',
      context: {
        actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_boundary')),
        exercisedCapability: 'system',
        idempotencyKey: 'guest-expire-at-deadline',
        correlationId,
        source: 'scheduler',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    });
    expect(atDeadline.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle).toMatchObject({
      status: 'cancelled',
      reasonCode: 'reservation_expired',
    });
  });

  it('expires a partially funded pending guest Booking without mutating Payment', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await runCommands(executor, '2026-01-01T10:00:00.000Z').execute(guestCreateEnvelope());
    expect(
      (
        await runCommands(executor, '2026-01-01T10:10:00.000Z').execute({
          kind: 'record_provider_payment_event',
          context: {
            actor: accountCommandActor(adminAccountId),
            exercisedCapability: 'administrator',
            idempotencyKey: 'guest-expire-partial-pay',
            correlationId,
            source: 'admin_callable',
            expectedRevision: AggregateRevisionSchema.parse(1),
          },
          intent: {
            paymentId,
            amount: 5_000,
            sourceKind: 'manual_external',
            manualReference: 'guest-expire-partial-pay-ref',
          },
        })
      ).status
    ).toBe('success');

    const expireResult = await runCommands(executor, '2026-01-01T11:01:00.000Z').execute({
      kind: 'expire_guest_reservation',
      context: {
        actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_partial_unpaid')),
        exercisedCapability: 'system',
        idempotencyKey: 'guest-expire-partial',
        correlationId,
        source: 'scheduler',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId },
    });
    expect(expireResult.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle).toMatchObject({
      status: 'cancelled',
      reasonCode: 'reservation_expired',
    });
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toMatchObject({
      paidAmount: 5_000,
      outstandingAmount: 7_000,
      paymentStatus: 'partially_paid',
      revision: 2,
    });
  });

  it('does not expire a confirmed guest Booking', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    await runCommands(executor, '2026-01-01T10:00:00.000Z').execute(guestCreateEnvelope());
    expect(
      (
        await runCommands(executor, '2026-01-01T10:10:00.000Z').execute({
          kind: 'record_provider_payment_event',
          context: {
            actor: accountCommandActor(adminAccountId),
            exercisedCapability: 'administrator',
            idempotencyKey: 'guest-expire-confirmed-pay',
            correlationId,
            source: 'admin_callable',
            expectedRevision: AggregateRevisionSchema.parse(1),
          },
          intent: {
            paymentId,
            amount: 12_000,
            sourceKind: 'manual_external',
            manualReference: 'guest-expire-confirmed-pay-ref',
          },
        })
      ).status
    ).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'confirmed'
    );

    const result = await runCommands(executor, '2026-01-01T11:30:00.000Z').execute({
      kind: 'expire_guest_reservation',
      context: {
        actor: systemCommandActor(SystemActorIdSchema.parse('system_guest_expiry_confirmed')),
        exercisedCapability: 'system',
        idempotencyKey: 'guest-expire-confirmed',
        correlationId,
        source: 'scheduler',
        expectedRevision: AggregateRevisionSchema.parse(2),
      },
      intent: { bookingId },
    });
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'confirmed'
    );
  });
});

describe('guest pending cancellation command', () => {
  it('cancels via guest token without wallet effects', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const commands = runCommands(executor);
    const createResult = await commands.execute(guestCreateEnvelope());
    const credential = createResult.payload?.guestActionCredential;
    expect(credential).toBeDefined();
    const nonce = credential!.nonce;
    const signature = credential!.signature;

    const result = await commands.execute({
      kind: 'request_booking_cancellation',
      context: {
        actor: guestCommandActor(guestSubjectId),
        exercisedCapability: 'guest',
        idempotencyKey: 'guest-cancel-01',
        correlationId,
        source: 'guest_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
        transportMetadata: {
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: signature,
        },
      },
      intent: { bookingId },
    });
    expect(result.status).toBe('success');
    const updated = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data;
    expect(updated?.lifecycle).toMatchObject({
      status: 'cancelled',
      reasonCode: 'guest_cancelled',
    });
  });

  it('rejects voluntary cancellation after partial payment without changing lifecycle or money', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const commands = runCommands(executor);
    const createResult = await commands.execute(guestCreateEnvelope());
    const credential = createResult.payload?.guestActionCredential;
    expect(credential).toBeDefined();
    const paymentResult = await commands.execute({
      kind: 'record_provider_payment_event',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-cancel-partial-payment',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: {
        paymentId,
        amount: 5_000,
        sourceKind: 'manual_external',
        manualReference: 'guest-cancel-partial-payment-ref',
      },
    });
    expect(paymentResult.status).toBe('success');
    const before = executor.snapshot().docs.get(`payments/${paymentId}`)?.data;
    const result = await commands.execute({
      kind: 'request_booking_cancellation',
      context: {
        actor: guestCommandActor(guestSubjectId),
        exercisedCapability: 'guest',
        idempotencyKey: 'guest-cancel-partial-rejected',
        correlationId,
        source: 'guest_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
        transportMetadata: {
          [GUEST_ACTION_NONCE_TRANSPORT_KEY]: credential!.nonce,
          [GUEST_ACTION_SIGNATURE_TRANSPORT_KEY]: credential!.signature,
        },
      },
      intent: { bookingId },
    });
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.error.code : '').toBe('invalid_transition');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.lifecycle.status).toBe(
      'pending'
    );
    expect(executor.snapshot().docs.get(`payments/${paymentId}`)?.data).toEqual(before);
  });
});

describe('link_guest_booking_to_account command', () => {
  function linkEnvelope(
    guestLinkCredential?: GuestBookingActionCredential['linkCredential']
  ): CommandEnvelope<'link_guest_booking_to_account'> {
    return {
      kind: 'link_guest_booking_to_account',
      context: {
        actor: accountCommandActor(linkAccountId),
        exercisedCapability: 'account_owner',
        idempotencyKey: 'guest-link-01',
        correlationId,
        source: 'client_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { bookingId, participantId, guestLinkCredential },
    };
  }

  it('requires proof and rejects a reservation-status credential for an older Booking', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(fixtureWithoutParticipant());
    const commands = runCommands(executor);
    const envelope = guestCreateEnvelope();
    const created = await commands.execute({
      ...envelope,
      context: { ...envelope.context, idempotencyKey: 'legacy-guest-booking-link' },
    });
    if (created.status !== 'success') throw new Error('Guest booking fixture failed');
    expect(created.payload?.guestActionCredential?.linkCredential).toBeUndefined();
    const statusProof = created.payload?.guestActionCredential?.statusCredential;
    const profileProof = created.payload?.guestActionCredential?.profileCompletionCredential;
    expect(statusProof).toBeDefined();
    expect(profileProof).toBeDefined();
    const before = executor.snapshot();
    for (const envelope of [linkEnvelope(), linkEnvelope(statusProof), linkEnvelope(profileProof)]) {
      expect(await commands.execute(envelope)).toMatchObject({
        status: 'error',
        error: { code: 'unauthorized' },
      });
    }
    expect(executor.snapshot()).toEqual(before);
  });

  it('links unmanaged guest participant without rewriting booking origin', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(
      fixtureWithoutParticipant({
        [`users/${linkAccountId}/wallet/state`]: WalletSchema.parse({
          accountId: linkAccountId,
          currency: 'KZT',
          balance: 18_000,
          revision: 1,
          eventRevision: 1,
          createdAt: decidedAt,
          updatedAt: decidedAt,
        }),
      })
    );
    const commands = runCommands(executor);
    const entry = guestCreateEnvelope();
    const create = {
      ...entry,
      context: { ...entry.context, idempotencyKey: 'create-guest-private:49ae19d3fda24338999ceeacfc4ebdf2' },
    };
    const created = await commands.execute(create);
    if (created.status !== 'success') throw new Error('Guest booking fixture failed');
    const proof = created.payload?.guestActionCredential?.linkCredential;
    if (!proof) throw new Error('Guest booking fixture is missing link proof');
    expect(await commands.execute(create)).toEqual(created);
    expect(await commands.execute(entry)).toMatchObject({ status: 'error' });
    const before = executor.snapshot();
    const bookingBefore = before.docs.get(`bookings/${bookingId}`)?.data;
    const paymentBefore = before.docs.get(`payments/${paymentId}`)?.data;
    expect(bookingBefore?.payerAccountId).toBeUndefined();
    expect(paymentBefore?.payerAccountId).toBeUndefined();
    expect(
      resolveRefundDestination({
        booking: bookingBefore as unknown as Booking,
        payment: paymentBefore as unknown as Payment,
      })
    ).toBe('manual_external');

    const link = linkEnvelope(proof);
    const result = await commands.execute(link);
    expect(result.status).toBe('success');
    const snapshot = executor.snapshot();
    const booking = snapshot.docs.get(`bookings/${bookingId}`)?.data;
    const payment = snapshot.docs.get(`payments/${paymentId}`)?.data;
    expect(snapshot.docs.get(`participants/${participantId}`)?.data.management.kind).toBe(
      'managed'
    );
    expect(booking?.attribution.bookingOrigin).toBe('guest');
    expect(booking?.attribution.bookedBy).toEqual({
      kind: 'guest',
      guestSubjectId,
    });
    expect(booking?.lifecycle.status).toBe('pending');
    expect(booking?.payerAccountId).toBe(linkAccountId);
    expect(payment?.payerAccountId).toBe(linkAccountId);
    expect(booking?.payerAccountId).toBe(payment?.payerAccountId);
    const linkOutbox = [...snapshot.docs.entries()]
      .filter(([path]) => path.startsWith('domain_outbox/'))
      .map(([, doc]) => doc.data)
      .filter((doc) => doc.templateId === 'guest_booking_linked');
    expect(linkOutbox).toEqual([
      expect.objectContaining({
        recipient: { kind: 'account', id: linkAccountId },
        channel: 'in_app',
      }),
    ]);
    expect(await commands.execute(create)).toMatchObject({
      status: 'error',
      error: { code: 'unauthorized' },
    });
    expect(payment?.paidAmount).toBe(paymentBefore?.paidAmount);
    expect(payment?.outstandingAmount).toBe(paymentBefore?.outstandingAmount);
    expect(payment?.paymentStatus).toBe(paymentBefore?.paymentStatus);
    expect(payment?.eventRevision).toBe(paymentBefore?.eventRevision);
    expect(
      resolveRefundDestination({
        booking: booking as unknown as Booking,
        payment: payment as unknown as Payment,
      })
    ).toBe('wallet');
    expect(snapshot.docs.get(`users/${linkAccountId}/wallet/state`)?.data.balance).toBe(18_000);
    expect([...snapshot.docs.keys()].filter((path) => path.startsWith('monetary_events/'))).toEqual(
      []
    );
    expect(await commands.execute(link)).toEqual(result);
    expect(await commands.execute({
      ...link,
      context: { ...link.context, actor: accountCommandActor(adminAccountId), expectedRevision: AggregateRevisionSchema.parse(2) },
    })).toMatchObject({ status: 'error', error: { code: 'forbidden' } });
    expect(executor.snapshot()).toEqual(snapshot);
  });
});

describe('guest booking schedule occupancy guards', () => {
  const adminAccountId = AccountIdSchema.parse('account_guest_schedule_admin');
  const otherInstructorId = InstructorIdSchema.parse('instructor_guest_schedule_other');
  const existingBookingId = BookingIdSchema.parse('booking_guest_schedule_existing');
  const guestBookingId = BookingIdSchema.parse('booking_guest_schedule_attempt');

  function scheduleFixture(extra: Record<string, unknown> = {}) {
    return baseFixture({
      [`users/${adminAccountId}`]: AccountSchema.parse({
        accountId: adminAccountId,
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_admin',
          lastChangedByCommandId: 'command_seed_admin',
          correlationId,
        },
      }),
      [`instructors/${otherInstructorId}`]: {
        id: otherInstructorId,
        name: 'Other Coach',
        pricePerHourKZT: 12_000,
        isAvailable: true,
      },
      ...extra,
    });
  }

  function guestEnvelopeForAttempt(
    bookingIdValue: string,
    localTime: string,
    instructor = instructorId,
    idempotencyKey = `guest-schedule-${bookingIdValue}-${localTime}`
  ): CommandEnvelope<'create_guest_booking_request'> {
    const parsedBookingId = BookingIdSchema.parse(bookingIdValue);
    return {
      kind: 'create_guest_booking_request',
      context: {
        actor: guestCommandActor(guestSubjectIdFromBookingId(parsedBookingId)),
        exercisedCapability: 'guest',
        idempotencyKey,
        correlationId,
        source: 'guest_callable',
        calendarInput: {
          localDate: '2026-01-15',
          localTime,
          durationMinutes: 60,
        },
        timezone: 'Asia/Almaty',
        transportMetadata: guestParticipantTransport(),
      },
      intent: {
        bookingId: parsedBookingId,
        instructorId: instructor,
        participantIds: [participantId],
      },
    };
  }

  async function seedConfirmedLesson(input: {
    bookingId: string;
    localTime: string;
    instructor?: string;
    participantIdValue?: string;
  }) {
    const payerAccountId = AccountIdSchema.parse('account_guest_schedule_payer');
    const managementId = `management_${input.bookingId}`;
    const localParticipantId = ParticipantIdSchema.parse(
      input.participantIdValue ?? 'participant_guest_schedule_existing'
    );
    const docs = scheduleFixture({
      [`users/${payerAccountId}`]: seedAccount(payerAccountId),
      [`users/${payerAccountId}/wallet/state`]: WalletSchema.parse({
        accountId: payerAccountId,
        currency: 'KZT',
        balance: 50_000,
        revision: 1,
        eventRevision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
      }),
      'lesson_pricing_settings/lesson_booking': {
        settingsId: 'lesson_booking',
        additionalParticipantSurchargePerHourKzt: 6_000,
        maxParticipantsPerLesson: 1,
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_pricing',
          lastChangedByCommandId: 'command_seed_pricing',
          correlationId,
        },
      },
      [`participants/${localParticipantId}`]: {
        participantId: localParticipantId,
        displayName: 'Existing Participant',
        age: { kind: 'age_years', years: 20 },
        skillLevel: 'intermediate',
        discipline: 'ski',
        management: { kind: 'managed', participantManagementId: managementId },
        lifecycle: { status: 'active' },
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_participant',
          lastChangedByCommandId: 'command_seed_participant',
          correlationId,
        },
      },
      [`participant_management/${managementId}`]: {
        participantManagementId: managementId,
        participantId: localParticipantId,
        accountId: payerAccountId,
        role: 'owner',
        authority: 'self',
        status: 'active',
        revision: 1,
        createdAt: decidedAt,
        updatedAt: decidedAt,
        audit: {
          createdByCommandId: 'command_seed_management',
          lastChangedByCommandId: 'command_seed_management',
          correlationId,
        },
      },
    });
    const seededExecutor = createInMemoryCanonicalTransactionExecutor(docs);
    const commands = runCommands(seededExecutor);
    const result = await commands.execute({
      kind: 'create_confirmed_booking',
      context: {
        actor: accountCommandActor(payerAccountId),
        exercisedCapability: 'account_owner',
        idempotencyKey: `seed-confirmed-${input.bookingId}`,
        correlationId,
        source: 'client_callable',
        calendarInput: {
          localDate: '2026-01-15',
          localTime: input.localTime,
          durationMinutes: 60,
        },
        timezone: 'Asia/Almaty',
      },
      intent: {
        bookingId: BookingIdSchema.parse(input.bookingId),
        instructorId: InstructorIdSchema.parse(input.instructor ?? instructorId),
        participantIds: [localParticipantId],
      },
    });
    expect(result.status).toBe('success');
    return seededExecutor;
  }

  async function seedAdministrativeBlock(
    executor: ReturnType<typeof createInMemoryCanonicalTransactionExecutor>,
    input: {
      blockId: string;
      kind: 'break' | 'day_off';
      localTime: string;
      durationMinutes: number;
    }
  ) {
    const commands = runCommands(executor);
    const result = await commands.execute({
      kind: 'create_administrative_availability_block',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: `seed-block-${input.blockId}`,
        correlationId,
        source: 'admin_callable',
        calendarInput: {
          localDate: '2026-01-15',
          localTime: input.localTime,
          durationMinutes: input.durationMinutes,
        },
        timezone: 'Asia/Almaty',
      },
      intent: {
        blockId: AdministrativeAvailabilityBlockIdSchema.parse(input.blockId),
        instructorId,
        kind: input.kind,
        notes: input.kind,
        reasonExplanation: 'Guest schedule guard test',
      },
    });
    expect(result.status).toBe('success');
  }

  it('allows guest booking on a free slot', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(scheduleFixture());
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '09:00')
    );
    expect(result.status).toBe('success');
  });

  it('rejects guest booking overlapping an existing lesson booking', async () => {
    const executor = await seedConfirmedLesson({
      bookingId: existingBookingId,
      localTime: '10:00',
    });
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '10:30')
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('instructor_conflict');
    }
    expect(executor.snapshot().docs.has(`bookings/${guestBookingId}`)).toBe(false);
  });

  it('rejects guest booking overlapping an active break', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(scheduleFixture());
    await seedAdministrativeBlock(executor, {
      blockId: 'block_guest_schedule_break',
      kind: 'break',
      localTime: '12:00',
      durationMinutes: 60,
    });
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '12:30')
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('instructor_conflict');
    }
  });

  it('rejects guest booking overlapping an active day_off', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(scheduleFixture());
    await seedAdministrativeBlock(executor, {
      blockId: 'block_guest_schedule_day_off',
      kind: 'day_off',
      localTime: '08:00',
      durationMinutes: 660,
    });
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '09:00')
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('instructor_conflict');
    }
  });

  it('rejects guest booking overlapping a CourseDay instructor occupancy', async () => {
    const courseId = CourseIdSchema.parse('course_guest_schedule');
    const courseDayId = CourseDayIdSchema.parse('course_day_guest_schedule');
    const placeholderEnd = timestampFromDate(new Date('2026-01-15T03:00:00.000Z'));
    const executor = createInMemoryCanonicalTransactionExecutor(
      scheduleFixture({
        [`courses/${courseId}`]: {
          courseId,
          title: 'Guest Schedule Course',
          lifecycle: 'active',
          price: 12_000,
          capacity: { totalSeats: 8, availableSeats: 8 },
          instructorRosterIds: [instructorId],
          startAt: placeholderEnd,
          scheduleProjection: {
            courseDayCount: 1,
            finalCourseDayEndsAt: placeholderEnd,
            courseScheduleRevision: 1,
          },
          revision: 1,
          createdAt: decidedAt,
          updatedAt: decidedAt,
          audit: {
            createdByCommandId: 'command_seed_course',
            lastChangedByCommandId: 'command_seed_course',
            correlationId,
          },
        },
      })
    );
    const createDay = await runCommands(executor).execute({
      kind: 'create_course_day',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'seed-course-day-guest-schedule',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
        calendarInput: {
          localDate: '2026-01-15',
          localTime: '14:00',
          durationMinutes: 120,
        },
        timezone: 'Asia/Almaty',
      },
      intent: { courseDayId, courseId, instructorId },
    });
    expect(createDay.status).toBe('success');

    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '15:00')
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('instructor_conflict');
    }
    expect(executor.snapshot().docs.has(`bookings/${guestBookingId}`)).toBe(false);
  });

  it('allows adjacent guest booking immediately after an existing lesson', async () => {
    const executor = await seedConfirmedLesson({
      bookingId: existingBookingId,
      localTime: '09:00',
    });
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '10:00')
    );
    expect(result.status).toBe('success');
  });

  it('allows the same interval for a different instructor', async () => {
    const executor = await seedConfirmedLesson({
      bookingId: existingBookingId,
      localTime: '10:00',
      instructor: instructorId,
      participantIdValue: 'participant_guest_schedule_other_lesson',
    });
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '10:00', otherInstructorId)
    );
    expect(result.status).toBe('success');
  });

  it('does not block guest booking after an administrative block is released', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(scheduleFixture());
    const blockId = AdministrativeAvailabilityBlockIdSchema.parse('block_guest_schedule_released');
    await seedAdministrativeBlock(executor, {
      blockId,
      kind: 'break',
      localTime: '14:00',
      durationMinutes: 60,
    });
    const release = await runCommands(executor).execute({
      kind: 'release_administrative_availability_block',
      context: {
        actor: accountCommandActor(adminAccountId),
        exercisedCapability: 'administrator',
        idempotencyKey: 'guest-schedule-release-block',
        correlationId,
        source: 'admin_callable',
        expectedRevision: AggregateRevisionSchema.parse(1),
      },
      intent: { blockId, reasonExplanation: 'Guest schedule guard release test' },
    });
    expect(release.status).toBe('success');
    const result = await runCommands(executor).execute(
      guestEnvelopeForAttempt(guestBookingId, '14:00')
    );
    expect(result.status).toBe('success');
  });

  it('replays the same guest create command without duplicate writes', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(scheduleFixture());
    const envelope = guestEnvelopeForAttempt(guestBookingId, '11:00', instructorId, privateCreateKey);
    const first = await runCommands(executor).execute(envelope);
    const second = await runCommands(executor).execute(envelope);
    expect(first.status).toBe('success');
    expect(second.status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${guestBookingId}`)).toBeDefined();
    expect(
      [...executor.snapshot().docs.keys()].filter((path) => path.startsWith('activity_logs/'))
        .length
    ).toBe(1);
  });
});

describe('guest booking audit registry', () => {
  it('creates one activity log per mutation', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture());
    const commands = runCommands(executor);
    const envelope = guestCreateEnvelope();
    await commands.execute(envelope);
    const identity = resolveCommandIdempotencyIdentity(envelope);
    expect(
      executor
        .snapshot()
        .docs.has(`activity_logs/${activityLogIdFromCommandId(identity.commandKey)}`)
    ).toBe(true);
  });
});


describe('lesson catalog admission', () => {
  it.each(['advanced', 'ADVANCED', 'unknown_level'])('rejects archived/unknown %s before money or reservations', async (difficulty) => {
    const catalog = {
      levels: DEFAULT_LESSON_LEVELS.map((level) => ({ ...level, isActive: level.id !== 'advanced' })),
      revision: 1, createdAt: decidedAt, updatedAt: decidedAt,
      audit: { createdByCommandId: 'command_seed', lastChangedByCommandId: 'command_seed', correlationId },
    };
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture({ 'settings/lesson_levels': catalog }));
    const original = guestCreateEnvelope();
    const request = { ...original, intent: { ...original.intent, difficulty } };
    const result = await runCommands(executor).execute(request);
    expect(result).toMatchObject({ status: 'error', error: { code: 'validation' } });
    expect(executor.snapshot().docs.has(`bookings/${bookingId}`)).toBe(false);
    expect(executor.snapshot().docs.has(`payments/${paymentId}`)).toBe(false);
    expect([...executor.snapshot().docs.keys()].some((path) => path.startsWith('resource_claims/'))).toBe(false);
  });
  it('accepts a new catalog ID without changing code or rewriting other references', async () => {
    const catalog = {
      levels: [...DEFAULT_LESSON_LEVELS, { id: 'race', nameRu: 'Гонки', nameEn: 'Race', marker: '🏁', order: 5, isActive: true }],
      revision: 1, createdAt: decidedAt, updatedAt: decidedAt,
      audit: { createdByCommandId: 'command_seed', lastChangedByCommandId: 'command_seed', correlationId },
    };
    const executor = createInMemoryCanonicalTransactionExecutor(baseFixture({ 'settings/lesson_levels': catalog }));
    const original = guestCreateEnvelope();
    const request = { ...original, intent: { ...original.intent, difficulty: 'race' } };
    expect((await runCommands(executor).execute(request)).status).toBe('success');
    expect(executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.difficulty).toBe('race');
  });
});

describe('school timezone authority for guests', () => {
  it('rejects a spoofed timezone and creates no booking', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(
      fixtureWithoutParticipant({ 'resort_data/config': { timeZone: 'UTC' } })
    );
    const envelope = guestCreateEnvelope();
    const result = await runCommands(executor).execute(envelope);
    expect(result.status).toBe('error');
    expect(executor.snapshot().docs.has(`bookings/${bookingId}`)).toBe(false);
  });
  it('creates a guest booking using the configured school timezone', async () => {
    const executor = createInMemoryCanonicalTransactionExecutor(
      fixtureWithoutParticipant({ 'resort_data/config': { timeZone: 'Europe/Paris' } })
    );
    const envelope = guestCreateEnvelope();
    const result = await runCommands(executor).execute({
      ...envelope,
      context: { ...envelope.context, timezone: 'Europe/Paris' },
    });
    expect(result.status).toBe('success');
    const occurrence = executor.snapshot().docs.get(`bookings/${bookingId}`)?.data.occurrence;
    expect(occurrence.timeZone).toBe('Europe/Paris');
    expect(occurrence.interval.startsAt.seconds).toBe(Date.parse('2026-01-15T08:00:00Z') / 1000);
  });
});
