import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, getApps, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  AccountSchema,
  AggregateRevisionSchema,
  BookingIdSchema,
  BookingSchema,
  CorrelationIdSchema,
  COMMAND_IDEMPOTENCY_SCHEMA_VERSION,
  commandSuccessResult,
  toStoredCommandResult,
  PaymentSchema,
  PaymentIdSchema,
  WalletSchema,
  accountCommandActor,
  initialBookingOccurrenceIdFromBookingId,
  monetaryEventIdFromAdminWalletPayment,
  monetaryEventIdFromCommandEffect,
  paymentIdFromBookingId,
  resolveCommandIdempotencyIdentity,
  timestampFromDate,
  type CommandEnvelope,
} from '@ski-academy/shared-domain';
import { createAuthoritativeCommandClock } from '../commands/commandClock';
import { createProductionCanonicalCommands } from '../commands/canonicalCommands';
import { createFirestoreCanonicalTransactionExecutor } from '../transactions/firestoreTransactionExecutor';

const PROJECT_ID = 'demo-ski-school-e2e';
const correlationId = CorrelationIdSchema.parse('correlation_finance_emulator_01');
const correlationIdB = CorrelationIdSchema.parse('correlation_finance_emulator_02');
const accountId = 'account_finance_emulator_01';
const paymentIdA = PaymentIdSchema.parse('payment_finance_emulator_01');
const paymentIdB = PaymentIdSchema.parse('payment_finance_emulator_02');
const walletPayBookingId = BookingIdSchema.parse('booking_finance_emulator_wallet_01');
const walletPayPaymentId = paymentIdFromBookingId(walletPayBookingId);
const decidedAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));

let app: App;
let firestore: Firestore;

const runsOnFirestoreEmulator = Boolean(
  process.env.FIREBASE_EMULATOR_HUB ?? process.env.FIRESTORE_EMULATOR_HOST
);

function seedAccount() {
  return AccountSchema.parse({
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
  });
}

function seedWallet(balance: number) {
  return WalletSchema.parse({
    accountId,
    currency: 'KZT',
    balance,
    revision: 1,
    eventRevision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
  });
}

function seedPayment(paymentId: typeof paymentIdA, subjectId: string) {
  return PaymentSchema.parse({
    paymentId,
    subjectType: 'booking',
    subjectId,
    currency: 'KZT',
    originalPrice: 100_000,
    price: 100_000,
    paidAmount: 100_000,
    refundedAmount: 0,
    retainedAmount: 100_000,
    settledAmount: 100_000,
    writtenOffAmount: 0,
    outstandingAmount: 0,
    paymentStatus: 'paid',
    incrementalRequirements: [],
    revision: 1,
    eventRevision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
  });
}

function seedUnpaidWalletPayment() {
  return PaymentSchema.parse({
    paymentId: walletPayPaymentId,
    subjectType: 'booking',
    subjectId: walletPayBookingId,
    currency: 'KZT',
    originalPrice: 70_000,
    price: 70_000,
    paidAmount: 0,
    refundedAmount: 0,
    retainedAmount: 0,
    settledAmount: 0,
    writtenOffAmount: 0,
    outstandingAmount: 70_000,
    paymentStatus: 'unpaid',
    incrementalRequirements: [],
    payerAccountId: accountId,
    revision: 1,
    eventRevision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
  });
}

function seedWalletPayBooking() {
  return BookingSchema.parse({
    bookingId: walletPayBookingId,
    attribution: {
      bookingOrigin: 'admin',
      bookedBy: { kind: 'account', accountId },
    },
    party: {
      kind: 'individual',
      participantIds: ['participant_finance_emulator_01'],
    },
    occurrence: {
      occurrenceId: initialBookingOccurrenceIdFromBookingId(walletPayBookingId),
      instructorId: 'instructor_finance_emulator_01',
      interval: {
        startsAt: timestampFromDate(new Date('2026-01-15T04:00:00.000Z')),
        endsAt: timestampFromDate(new Date('2026-01-15T05:00:00.000Z')),
      },
      timeZone: 'Asia/Almaty',
      scheduleRevision: 1,
      serviceParty: { participantIds: ['participant_finance_emulator_01'] },
    },
    lifecycle: { status: 'confirmed' },
    paymentId: walletPayPaymentId,
    payerAccountId: accountId,
    revision: 1,
    createdAt: decidedAt,
    updatedAt: decidedAt,
    audit: {
      createdByCommandId: 'command_seed_booking',
      lastChangedByCommandId: 'command_seed_booking',
      correlationId,
    },
  });
}

async function clearCollections(collections: readonly string[]): Promise<void> {
  for (const collection of collections) {
    const snapshot = await firestore.collection(collection).get();
    if (snapshot.empty) continue;
    const batch = firestore.batch();
    for (const doc of snapshot.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
  }
}

async function seedSharedWalletFixture(): Promise<void> {
  await clearCollections([
    'users',
    'payments',
    'monetary_events',
    'activity_logs',
    'command_idempotency',
    'provider_event_receipts',
  ]);
  await firestore.collection('users').doc(accountId).set(seedAccount());
  await firestore
    .collection('users')
    .doc(accountId)
    .collection('wallet')
    .doc('state')
    .set(seedWallet(5_000));
  await firestore.collection('payments').doc(paymentIdA).set(seedPayment(paymentIdA, 'booking_a'));
  await firestore.collection('payments').doc(paymentIdB).set(seedPayment(paymentIdB, 'booking_b'));
}

function buildPriceIncreaseEnvelope(input: {
  idempotencyKey: string;
  correlation: typeof correlationId;
  paymentId: typeof paymentIdA;
  label: string;
}): CommandEnvelope<'adjust_service_price'> {
  return {
    kind: 'adjust_service_price',
    context: {
      actor: accountCommandActor(accountId),
      exercisedCapability: 'administrator',
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlation,
      source: 'admin_callable',
      expectedRevision: AggregateRevisionSchema.parse(1),
    },
    intent: {
      paymentId: input.paymentId,
      newPrice: 110_000,
      fundingAmount: 4_000,
      walletAccountId: accountId,
      reasonExplanation: input.label,
    },
  };
}

describe.skipIf(!runsOnFirestoreEmulator)('finance commands emulator concurrency', () => {
  beforeAll(() => {
    process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
    app = getApps().length > 0 ? getApps()[0]! : initializeApp({ projectId: PROJECT_ID });
    firestore = getFirestore(app);
  }, 30_000);

  afterAll(async () => {
    if (app) {
      await deleteApp(app);
    }
  });

  beforeEach(async () => {
    await seedSharedWalletFixture();
  });

  it('keeps old-client calls read-only across every retired setting state', async () => {
    const settingRef = firestore.doc('settings/starter_credit');
    const walletRef = firestore.doc(`users/${accountId}/wallet/state`);
    const markerRef = firestore.doc(`users/${accountId}/wallet/starter_credit_grant`);
    const commands = createProductionCanonicalCommands(
      { clock: createAuthoritativeCommandClock(new Date('2026-01-01T00:00:00.000Z')) },
      createFirestoreCanonicalTransactionExecutor(firestore)
    );
    const command: CommandEnvelope<'grant_starter_credit'> = {
      kind: 'grant_starter_credit',
      context: {
        actor: accountCommandActor(accountId),
        exercisedCapability: 'account_owner',
        idempotencyKey: 'grant-starter-credit-v1',
        correlationId,
        source: 'client_callable',
      },
      intent: {},
    };
    const historicalKey = resolveCommandIdempotencyIdentity(command);
    const recordRef = firestore.doc(historicalKey.recordPath.slice(1));
    const eventRef = firestore.doc(
      `monetary_events/${monetaryEventIdFromCommandEffect(historicalKey.commandKey, 0)}`
    );
    const historicalResult = commandSuccessResult(command.kind, correlationId);
    try {
      await walletRef.delete();
      for (const setting of [undefined, {}, { amountKzt: 250 }, { amountKzt: 0 }, { amountKzt: 'bad' }]) {
        if (setting) await settingRef.set(setting);
        else await settingRef.delete();
        expect(await commands.execute(command)).toEqual(historicalResult);
        expect(await Promise.all([commands.execute(command), commands.execute(command)]))
          .toEqual([historicalResult, historicalResult]);
        for (const ref of [walletRef, markerRef, recordRef, eventRef]) {
          expect((await ref.get()).exists).toBe(false);
        }
        expect((await settingRef.get()).data()).toEqual(setting);
      }

      await Promise.all([
        walletRef.set(seedWallet(250)),
        markerRef.set({ granted: true, amountKzt: 250, grantedAt: decidedAt }),
        eventRef.set({
          eventId: eventRef.id,
          eventKind: 'wallet_credit',
          currency: 'KZT',
          walletAccountId: accountId,
          walletBalanceDelta: 250,
          sourceKind: 'system',
          actor: command.context.actor,
          commandId: historicalKey.commandKey,
          correlationId,
          walletEventRevision: 1,
          occurredAt: decidedAt,
          recordedAt: decidedAt,
        }),
        recordRef.set({
          schemaVersion: COMMAND_IDEMPOTENCY_SCHEMA_VERSION,
          ...historicalKey.scope,
          actorScope: historicalKey.actorScope,
          fingerprint: historicalKey.fingerprint,
          commandKind: command.kind,
          completionState: 'completed',
          result: toStoredCommandResult(historicalResult),
          correlationId,
          decidedAt,
          createdAt: decidedAt,
        }),
      ]);
      const preservedRefs = [walletRef, markerRef, eventRef, recordRef, firestore.doc(`payments/${paymentIdA}`)];
      const before = await firestore.getAll(...preservedRefs);
      expect(await commands.execute({
        ...command,
        context: { ...command.context, correlationId: correlationIdB },
      })).toEqual(historicalResult);
      expect(await commands.execute({
        ...command,
        context: { ...command.context, idempotencyKey: 'starter-credit-new-key', correlationId: correlationIdB },
      })).toEqual(commandSuccessResult(command.kind, correlationIdB));
      const after = await firestore.getAll(...preservedRefs);
      expect(after.map((doc) => [doc.data(), doc.updateTime])).toEqual(
        before.map((doc) => [doc.data(), doc.updateTime])
      );
      for (const [collection, count] of [
        ['monetary_events', 1],
        ['command_idempotency', 1],
        ['payments', 2],
        ['activity_logs', 0],
      ] as const) {
        expect((await firestore.collection(collection).count().get()).data().count).toBe(count);
      }
    } finally {
      await Promise.all([settingRef.delete(), markerRef.delete()]);
    }
  });

  it(
    'funds a single price increase from the shared wallet on Firestore',
    async () => {
      const executor = createFirestoreCanonicalTransactionExecutor(firestore);
      const commands = createProductionCanonicalCommands(
        { clock: createAuthoritativeCommandClock(new Date('2026-01-01T00:00:00.000Z')) },
        executor
      );

      const envelope = buildPriceIncreaseEnvelope({
        idempotencyKey: 'wallet-debit-alone-a',
        correlation: correlationId,
        paymentId: paymentIdA,
        label: 'Single payment increase A',
      });

      const result = await commands.execute(envelope);
      expect(result.status).toBe('success');

      const walletSnapshot = await firestore
        .collection('users')
        .doc(accountId)
        .collection('wallet')
        .doc('state')
        .get();
      expect(walletSnapshot.data()?.balance).toBe(1_000);
    },
    30_000
  );

  it(
    'prevents concurrent wallet debits from overspending the same balance',
    async () => {
      const executor = createFirestoreCanonicalTransactionExecutor(firestore);
      const commands = createProductionCanonicalCommands(
        { clock: createAuthoritativeCommandClock(new Date('2026-01-01T00:00:00.000Z')) },
        executor
      );

      const envelopeA = buildPriceIncreaseEnvelope({
        idempotencyKey: 'concurrent-debit-a',
        correlation: correlationId,
        paymentId: paymentIdA,
        label: 'Concurrent increase A',
      });
      const envelopeB = buildPriceIncreaseEnvelope({
        idempotencyKey: 'concurrent-debit-b',
        correlation: correlationIdB,
        paymentId: paymentIdB,
        label: 'Concurrent increase B',
      });

      const aloneA = await commands.execute(envelopeA);
      expect(aloneA.status).toBe('success');

      await seedSharedWalletFixture();

      const aloneB = await commands.execute(envelopeB);
      expect(aloneB.status).toBe('success');

      await seedSharedWalletFixture();

      const settled = await Promise.allSettled([
        commands.execute(envelopeA),
        commands.execute(envelopeB),
      ]);

      const resultA = settled[0]?.status === 'fulfilled' ? settled[0].value : undefined;
      const resultB = settled[1]?.status === 'fulfilled' ? settled[1].value : undefined;
      expect(settled.every((outcome) => outcome.status === 'fulfilled')).toBe(true);

      const successes = [resultA, resultB].filter((result) => result?.status === 'success');
      const insufficient = [resultA, resultB].filter(
        (result) => result?.status === 'error' && result.error.code === 'insufficient_funds'
      );

      expect(successes).toHaveLength(1);
      expect(insufficient).toHaveLength(1);

      const walletSnapshot = await firestore
        .collection('users')
        .doc(accountId)
        .collection('wallet')
        .doc('state')
        .get();
      expect(walletSnapshot.data()?.balance).toBe(1_000);

      const events = await firestore.collection('monetary_events').get();
      expect(events.size).toBe(1);

      const audits = await firestore.collection('activity_logs').get();
      expect(audits.size).toBe(1);

      const idem = await firestore.collection('command_idempotency').get();
      expect(idem.size).toBe(1);

      const payments = await firestore.collection('payments').get();
      expect(payments.docs.filter((doc) => doc.data().revision === 2)).toHaveLength(1);
    },
    30_000
  );

  it(
    'does not duplicate monetary events on exact command replay',
    async () => {
      const executor = createFirestoreCanonicalTransactionExecutor(firestore);
      const environment = {
        clock: createAuthoritativeCommandClock(new Date('2026-01-01T00:00:00.000Z')),
      };
      const commands = createProductionCanonicalCommands(environment, executor);

      const envelope: CommandEnvelope<'record_manual_wallet_funding'> = {
        kind: 'record_manual_wallet_funding',
        context: {
          actor: accountCommandActor(accountId),
          exercisedCapability: 'administrator',
          idempotencyKey: 'wallet-replay-emulator',
          correlationId,
          source: 'admin_callable',
          expectedRevision: AggregateRevisionSchema.parse(1),
        },
        intent: {
          accountId,
          amount: 1_000,
          reasonExplanation: 'Replay test credit',
        },
      };

      await commands.execute(envelope);
      await commands.execute(envelope);

      const identity = resolveCommandIdempotencyIdentity(envelope);
      const eventId = monetaryEventIdFromCommandEffect(identity.commandKey, 0);
      const events = await firestore.collection('monetary_events').where('eventId', '==', eventId).get();
      expect(events.size).toBe(1);
    },
    30_000
  );

  it(
    'debits a linked unpaid lesson once under concurrent admin wallet payment attempts',
    async () => {
      await clearCollections([
        'users',
        'bookings',
        'payments',
        'monetary_events',
        'activity_logs',
        'command_idempotency',
        'provider_event_receipts',
      ]);
      await firestore.collection('users').doc(accountId).set(seedAccount());
      await firestore
        .collection('users')
        .doc(accountId)
        .collection('wallet')
        .doc('state')
        .set(seedWallet(80_000));
      await firestore.collection('bookings').doc(walletPayBookingId).set(seedWalletPayBooking());
      await firestore.collection('payments').doc(walletPayPaymentId).set(seedUnpaidWalletPayment());

      const executor = createFirestoreCanonicalTransactionExecutor(firestore);
      const commands = createProductionCanonicalCommands(
        { clock: createAuthoritativeCommandClock(new Date('2026-01-01T00:00:00.000Z')) },
        executor
      );

      const first: CommandEnvelope<'pay_service_from_wallet_as_administrator'> = {
        kind: 'pay_service_from_wallet_as_administrator',
        context: {
          actor: accountCommandActor(accountId),
          exercisedCapability: 'administrator',
          idempotencyKey: 'admin-wallet-concurrent-a',
          correlationId,
          source: 'admin_callable',
        },
        intent: { subjectKind: 'booking', bookingId: walletPayBookingId },
      };
      const second: CommandEnvelope<'pay_service_from_wallet_as_administrator'> = {
        ...first,
        context: {
          ...first.context,
          idempotencyKey: 'admin-wallet-concurrent-b',
          correlationId: correlationIdB,
        },
      };

      const [left, right] = await Promise.all([commands.execute(first), commands.execute(second)]);
      expect([left.status, right.status].sort()).toEqual(['success', 'success']);

      const walletSnapshot = await firestore
        .collection('users')
        .doc(accountId)
        .collection('wallet')
        .doc('state')
        .get();
      expect(walletSnapshot.data()?.balance).toBe(10_000);

      const paymentSnapshot = await firestore.collection('payments').doc(walletPayPaymentId).get();
      expect(paymentSnapshot.data()).toMatchObject({
        outstandingAmount: 0,
        paymentStatus: 'paid',
      });

      const eventId = monetaryEventIdFromAdminWalletPayment(walletPayPaymentId);
      const events = await firestore
        .collection('monetary_events')
        .where('eventId', '==', eventId)
        .get();
      expect(events.size).toBe(1);
    },
    30_000
  );
});
