import {
  assertFails,
  assertSucceeds,
  RulesTestContext,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  cleanupEmulatorTestEnvironment,
  initializeEmulatorTestEnvironment,
} from './helpers/firebaseEmulatorTestEnv';
import {
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BookingIdSchema,
  BookingSchema,
  OccurrenceIdSchema,
  ParticipantIdSchema,
  InstructorIdSchema,
  CorrelationIdSchema,
  CourseSchema,
  paymentIdFromBookingId,
  timestampFromDate,
} from '@ski-academy/shared-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PROD_COURSE_ID,
  PROD_USER_ID,
  buildCourseEnrollmentBooking,
  buildProdCourseSeed,
  prodBookingId,
} from './helpers/courseEnrollmentFixtures';
import { addHourLocksToBatch } from './helpers/hourLockFixtures';
import { readRepoFile } from './helpers/readRepoFile';
import {
  DEFAULT_STUDENT_DASHBOARD_LAYOUT,
  STUDENT_DASHBOARD_LAYOUT_SETTING_ID,
} from '../src/features/settings/studentDashboardLayout';

const PROJECT_ID = 'demo-ski-school-e2e';
const USER_ID = 'user-1';
const OTHER_USER_ID = 'user-2';
const ADMIN_ID = 'admin-1';
const OWNER_ID = 'owner-1';
const INSTRUCTOR_USER_ID = 'instructor-user-1';
const INSTRUCTOR_USER_ID_2 = 'instructor-user-2';
const CANONICAL_VICTIM_BOOKING_ID = 'booking_security_rule_01';

let testEnv: RulesTestEnvironment;

describe('Kaspi manual payment server-only boundaries', () => {
  it('denies customer, other account, guest and admin SDK-client access to bank evidence and configuration', async () => {
    const paths = [
      'payment_configuration/kaspi_manual',
      'payment_requests/known_request',
      'payment_requests/known_request/actions/known_action',
      'bank_receipt_guards/known_receipt',
    ];
    await seedData(async (context) => {
      for (const path of paths)
        await setDoc(doc(context.firestore(), path), {
          accountId: USER_ID,
          status: 'awaiting_payment',
          amount: 10000,
        });
      await setDoc(
        doc(context.firestore(), 'users', ADMIN_ID),
        userProfile(ADMIN_ID, 'admin@example.com', 'admin')
      );
    });
    for (const uid of [USER_ID, OTHER_USER_ID, ADMIN_ID, null]) {
      const db = (
        uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext()
      ).firestore();
      for (const path of paths) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(
          setDoc(doc(db, path), { status: 'confirmed', confirmedBy: uid, amount: 1 })
        );
        await assertFails(updateDoc(doc(db, path), { status: 'confirmed' }));
        await assertFails(deleteDoc(doc(db, path)));
      }
    }
  });
});

describe('public home projection (CA-PERF-02, S1-S5)', () => {
  const HOME = 'public_read_models/home';
  const DETAILS = `${HOME}/course_details/course_public`;
  const STATE = 'public_read_model_state/home';
  const TEST_ACTOR_ID = 'test-actor-public-home';
  const guest = () => testEnv.unauthenticatedContext().firestore();
  const roles = [USER_ID, INSTRUCTOR_USER_ID, ADMIN_ID, OWNER_ID, TEST_ACTOR_ID];

  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'client@example.com'));
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'coach@example.com'),
        instructorId: 'instructor-1',
      });
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(doc(db, 'users', TEST_ACTOR_ID), {
        ...userProfile(TEST_ACTOR_ID, 'actor@example.com'),
        dataScope: 'test',
      });
      await setDoc(doc(db, 'test_actors', TEST_ACTOR_ID), { status: 'active' });
      await setDoc(doc(db, HOME), { revision: 1 });
      await setDoc(doc(db, DETAILS), { revision: 1 });
      await setDoc(doc(db, STATE), { enabled: true });
      await setDoc(doc(db, 'public_read_models/other'), { revision: 1 });
    });
  });

  it('lets a guest get the home document and course details only', async () => {
    await assertSucceeds(getDoc(doc(guest(), HOME)));
    await assertSucceeds(getDoc(doc(guest(), DETAILS)));
    await assertFails(getDoc(doc(guest(), 'public_read_models/other')));
    await assertFails(getDoc(doc(guest(), `${HOME}/private/anything`)));
  });

  it('never allows listing', async () => {
    for (const db of [guest(), ...roles.map((uid) => testEnv.authenticatedContext(uid).firestore())]) {
      await assertFails(getDocs(collection(db, 'public_read_models')));
      await assertFails(getDocs(query(collection(db, `${HOME}/course_details`), limit(1))));
      await assertFails(getDocs(collectionGroup(db, 'course_details')));
      await assertFails(getDocs(collection(db, 'public_read_model_state')));
    }
  });

  it('keeps signed-in accounts and a restored TestActor on their scoped queries', async () => {
    for (const uid of roles) {
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertFails(getDoc(doc(db, HOME)));
      await assertFails(getDoc(doc(db, DETAILS)));
    }
  });

  it('denies every client write and any access to the state', async () => {
    for (const db of [guest(), ...roles.map((uid) => testEnv.authenticatedContext(uid).firestore())]) {
      await assertFails(getDoc(doc(db, STATE)));
      for (const path of [HOME, DETAILS, STATE, `${HOME}/course_details/new_course`]) {
        await assertFails(setDoc(doc(db, path), { revision: 2 }));
        await assertFails(updateDoc(doc(db, path), { revision: 2 }));
        await assertFails(deleteDoc(doc(db, path)));
      }
    }
  });

  it('closes the remaining details when the home document is removed', async () => {
    await seedData((context) => deleteDoc(doc(context.firestore(), HOME)));
    await assertFails(getDoc(doc(guest(), DETAILS)));
    // A missing home stays readable: the client sees it as absent and falls back.
    await assertSucceeds(getDoc(doc(guest(), HOME)));
  });
});

describe('student-dashboard-layout-settings-permissions', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'client@example.com'));
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'coach@example.com'),
        role: 'instructor',
      });
      await setDoc(
        doc(db, 'settings', STUDENT_DASHBOARD_LAYOUT_SETTING_ID),
        DEFAULT_STUDENT_DASHBOARD_LAYOUT
      );
    });
  });
  it('allows layout reads for clients, instructors and anonymous users via existing public settings policy', async () => {
    for (const context of [
      testEnv.authenticatedContext(USER_ID),
      testEnv.authenticatedContext(INSTRUCTOR_USER_ID),
      testEnv.unauthenticatedContext(),
    ]) {
      await assertSucceeds(
        getDoc(doc(context.firestore(), 'settings', STUDENT_DASHBOARD_LAYOUT_SETTING_ID))
      );
    }
  });
  it.each([ADMIN_ID, OWNER_ID])(
    'allows the authorized administrator %s to save layout',
    async (uid) => {
      await assertSucceeds(
        setDoc(
          doc(
            testEnv.authenticatedContext(uid).firestore(),
            'settings',
            STUDENT_DASHBOARD_LAYOUT_SETTING_ID
          ),
          { ...DEFAULT_STUDENT_DASHBOARD_LAYOUT, updatedBy: uid }
        )
      );
    }
  );
  it.each([USER_ID, INSTRUCTOR_USER_ID, null])(
    'denies create/update/delete for non-admin %s',
    async (uid) => {
      const db = (
        uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext()
      ).firestore();
      const ref = doc(db, 'settings', STUDENT_DASHBOARD_LAYOUT_SETTING_ID);
      await assertFails(setDoc(ref, DEFAULT_STUDENT_DASHBOARD_LAYOUT));
      await assertFails(updateDoc(ref, { order: ['weather'] }));
      await assertFails(deleteDoc(ref));
      await seedData(async (context) =>
        deleteDoc(doc(context.firestore(), 'settings', STUDENT_DASHBOARD_LAYOUT_SETTING_ID))
      );
      await assertFails(setDoc(ref, DEFAULT_STUDENT_DASHBOARD_LAYOUT));
    }
  );
});

const userProfile = (
  uid: string,
  email: string,
  role: 'user' | 'admin' = 'user',
  systemRole?: 'owner'
) => ({
  uid,
  email,
  displayName: uid,
  role,
  avatarUrl: '',
  balanceUSD: 100,
  revision: 1,
  createdAt: { seconds: 1700000000, nanoseconds: 0 },
  updatedAt: { seconds: 1700000000, nanoseconds: 0 },
  audit: { createdByCommandId: 'seed', lastChangedByCommandId: 'seed', correlationId: 'fixture' },
  accountId: uid,
  lifecycle: { status: 'active' },
  dataScope: 'live',
  ...(systemRole ? { systemRole } : {}),
});

describe('CA-SEC-05B direct wallet and chat scope boundaries', () => {
  it('denies direct cross-scope lookups and TEST access to LIVE bookings', async () => {
    const id = 'scope_boundary_actor';
    await seedData(async (context) => {
      const firestore = context.firestore();
      await setDoc(doc(firestore, 'users', id), {
        ...userProfile(id, 'actor@example.com'),
        dataScope: 'test',
      });
      await setDoc(doc(firestore, 'test_actors', id), { accountId: id, allowed: true });
      for (const name of [
        'courses',
        'course_catalog_content',
        'instructors',
        'availability_slots',
        'availability_hour_locks',
        'bookings',
        'notifications',
        'activity_logs',
        'wallet_ledger',
      ]) {
        await setDoc(doc(firestore, name, 'scoped-test-record'), {
          userId: id,
          dataScope: 'test',
          testSessionId: 'unrelated_session',
        });
      }
      await setDoc(doc(firestore, 'bookings', 'live-record'), { userId: id, status: 'confirmed' });
    });
    const admin = testEnv.authenticatedContext(OWNER_ID).firestore();
    for (const name of [
      'courses',
      'course_catalog_content',
      'instructors',
      'availability_slots',
      'availability_hour_locks',
      'bookings',
      'notifications',
      'activity_logs',
      'wallet_ledger',
    ]) {
      await assertFails(getDoc(doc(admin, name, 'scoped-test-record')));
      await assertFails(getDocs(collection(admin, name)));
    }
    const actor = testEnv.authenticatedContext(id).firestore();
    await assertFails(getDoc(doc(actor, 'bookings', 'live-record')));
  });
  const sessionId = 'test_security_a';
  const otherSessionId = 'test_security_b';
  const actorId = 'test_security_actor';
  const walletPath = `users/${actorId}/wallet/state`;
  const timestamp = { seconds: 1_790_000_000, nanoseconds: 0 };
  const metadata = {
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    audit: {
      createdByCommandId: 'seed',
      lastChangedByCommandId: 'seed',
      correlationId: 'security',
    },
  };
  const account = (accountId: string, dataScope = 'live') => ({
    ...userProfile(accountId, `${accountId}@example.com`),
    ...metadata,
    accountId,
    lifecycle: { status: 'active' },
    dataScope,
  });
  const wallet = (dataScope = 'live', testSessionId?: string) => ({
    ...metadata,
    accountId: actorId,
    currency: 'KZT',
    balance: 100,
    eventRevision: 1,
    dataScope,
    ...(testSessionId ? { testSessionId } : {}),
  });
  const seedActor = async () =>
    seedData(async (c) => {
      const db = c.firestore();
      await setDoc(doc(db, `users/${actorId}`), account(actorId, 'test'));
      await setDoc(doc(db, `test_actors/${actorId}`), {
        ...metadata,
        accountId: actorId,
        participantIds: ['participant_security_actor'],
        kind: 'test_parent',
        allowed: true,
        dataScope: 'test',
      });
      await setDoc(doc(db, `test_actor_assignments/${actorId}`), {
        revision: 1,
        updatedAt: timestamp,
        audit: metadata.audit,
        accountId: actorId,
        activeTestSessionId: sessionId,
      });
      for (const id of [sessionId, otherSessionId]) {
        await setDoc(doc(db, `test_sessions/${id}`), {
          ...metadata,
          testSessionId: id,
          schemaVersion: 1,
          status: 'active',
          label: 'Security fixture',
          createdByAccountId: OWNER_ID,
          config: { startingBalanceKzt: 100, clonedCourseIds: [] },
          inventoryRevision: 0,
        });
      }
      await setDoc(doc(db, walletPath), wallet('test', sessionId));
    });

  it.each([
    { dataScope: 'test', testSessionId: sessionId },
    { dataScope: 'live', testSessionId: sessionId },
    { dataScope: 'unknown' },
    {},
  ])('denies self-signup with an unproven scope: %j', async (scope) => {
    const uid = 'security_signup';
    const email = 'signup@example.com';
    const db = testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, `users/${uid}`), { uid, email, role: 'user', ...scope }));
  });

  it('decides by the Account record, not by a leftover registry entry', async () => {
    await seedData(async (c) => {
      const db = c.firestore();
      await setDoc(doc(db, `users/${actorId}`), account(actorId));
      await setDoc(doc(db, walletPath), wallet());
      await setDoc(doc(db, `test_actors/${actorId}`), { accountId: actorId, allowed: true });
    });
    const db = testEnv.authenticatedContext(actorId).firestore();
    await assertSucceeds(getDoc(doc(db, walletPath)));
    await seedData(async (c) =>
      updateDoc(doc(c.firestore(), `users/${actorId}`), { dataScope: 'test' })
    );
    await assertFails(getDoc(doc(db, walletPath)));
  });

  it('preserves LIVE own-wallet and empty-wallet reads, denies peers and raw finance', async () => {
    await seedData(async (c) => {
      await setDoc(doc(c.firestore(), `users/${actorId}`), account(actorId));
      await setDoc(doc(c.firestore(), `users/${OTHER_USER_ID}`), account(OTHER_USER_ID));
    });
    const db = testEnv.authenticatedContext(actorId).firestore();
    await assertSucceeds(getDoc(doc(db, walletPath)));
    await seedData(async (c) => setDoc(doc(c.firestore(), walletPath), wallet()));
    await assertSucceeds(getDoc(doc(db, walletPath)));
    await assertFails(
      getDoc(doc(testEnv.authenticatedContext(OTHER_USER_ID).firestore(), walletPath))
    );
    await assertFails(getDocs(collection(db, `users/${actorId}/wallet`)));
    await assertFails(getDoc(doc(db, 'payments/known_payment')));
    await assertFails(setDoc(doc(db, walletPath), wallet()));
  });

  it.each([null, { status: 'disabled' }, { status: 'unknown' }, 'active'])(
    'denies wallet access with invalid/inactive Account lifecycle %j',
    async (lifecycle) => {
      await seedData(async (c) => {
        await setDoc(doc(c.firestore(), walletPath), wallet());
        if (lifecycle !== null)
          await setDoc(doc(c.firestore(), `users/${actorId}`), {
            ...account(actorId),
            lifecycle,
          });
      });
      await assertFails(getDoc(doc(testEnv.authenticatedContext(actorId).firestore(), walletPath)));
    }
  );

  it.each([
    ['Account disabled', { lifecycle: { status: 'disabled' } }],
    ['Account stamped TEST', { dataScope: 'test' }],
    ['Account stamped with a session', { testSessionId: sessionId }],
    ['Account scope malformed', { dataScope: 'unknown' }],
  ] as const)(
    'rechecks LIVE wallet and notification authority using the same client after %s',
    async (_label, patch) => {
      await seedData(async (c) => {
        const db = c.firestore();
        await setDoc(doc(db, `users/${actorId}`), account(actorId));
        await setDoc(doc(db, walletPath), wallet());
        await setDoc(doc(db, 'notifications/live'), {
          userId: actorId,
          dataScope: 'live',
          isRead: false,
        });
      });
      const db = testEnv.authenticatedContext(actorId).firestore();
      await assertSucceeds(getDoc(doc(db, walletPath)));
      await assertSucceeds(updateDoc(doc(db, 'notifications/live'), { isRead: true }));
      await seedData(async (c) => updateDoc(doc(c.firestore(), `users/${actorId}`), patch));
      await assertFails(getDoc(doc(db, walletPath)));
      await assertFails(updateDoc(doc(db, 'notifications/live'), { isRead: false }));
    }
  );

  it.each([wallet('test', sessionId), wallet('test'), wallet('live', sessionId), wallet('unknown')])(
    'hides a non-LIVE wallet from a LIVE owner: %j',
    async (value) => {
      await seedData(async (c) => {
        await setDoc(doc(c.firestore(), `users/${actorId}`), account(actorId));
        await setDoc(doc(c.firestore(), walletPath), value);
      });
      await assertFails(getDoc(doc(testEnv.authenticatedContext(actorId).firestore(), walletPath)));
    }
  );

  // CA-ARCH-01 A6: a historical backup can bring back the whole mechanism at once: the
  // registry, the assignment, an active session and the TEST records. Nothing may open.
  describe('restored Test Session backup', () => {
    const scoped = { userId: actorId, dataScope: 'test', testSessionId: sessionId };
    const signals = `client_read_runtime/test/sessions/${sessionId}`;
    const revenue = `instructor_lesson_revenue/test_${sessionId}/instructors/coach_restored`;
    const mechanism = [
      `test_actors/${actorId}`,
      `test_actor_assignments/${actorId}`,
      `test_sessions/${sessionId}`,
      `test_sessions/${sessionId}/membership/${OWNER_ID}`,
      `${signals}/collections/courses`,
      `${signals}/accounts/${actorId}/collections/notifications`,
      `${signals}/accounts/${OWNER_ID}/collections/notifications`,
      revenue,
    ];
    const records = [
      'courses',
      'course_catalog_content',
      'instructors',
      'availability_slots',
      'availability_hour_locks',
      'bookings',
      'notifications',
      'activity_logs',
      'wallet_ledger',
    ].map((name) => `${name}/restored`);
    const liveOnly = [
      'client_read_runtime/live/collections/courses',
      `client_read_runtime/live/accounts/${actorId}/collections/notifications`,
      'instructor_lesson_revenue/state',
      'instructor_lesson_revenue/live/instructors/coach_restored',
      'courses/live',
    ];

    const seedBackup = async (profile: Record<string, unknown> = {}) => {
      await seedActor();
      await seedData(async (c) => {
        const db = c.firestore();
        await updateDoc(doc(db, `users/${actorId}`), { instructorId: 'coach_restored', ...profile });
        for (const path of mechanism.slice(3)) await setDoc(doc(db, path), { revision: 1 });
        for (const path of records) await setDoc(doc(db, path), scoped);
        for (const path of liveOnly) await setDoc(doc(db, path), { dataScope: 'live' });
        await setDoc(doc(db, 'notifications/live'), { userId: actorId, dataScope: 'live' });
        await setDoc(doc(db, `users/${USER_ID}`), {
          ...userProfile(USER_ID, 'coach@example.com'),
          instructorId: 'coach_restored',
        });
      });
    };

    it.each([
      ['Production shape', {}],
      ['stamped with its session', { testSessionId: sessionId }],
      ['LIVE with a session', { dataScope: 'live', testSessionId: sessionId }],
      ['administrator', { role: 'admin' }],
    ] as const)('refuses the TestActor everywhere (%s)', async (_label, profile) => {
      await seedBackup(profile);
      const db = testEnv.authenticatedContext(actorId).firestore();
      for (const path of [`users/${actorId}`, walletPath, ...mechanism, ...records, ...liveOnly])
        await assertFails(getDoc(doc(db, path)));
      for (const path of ['notifications/restored', 'notifications/live']) {
        await assertFails(updateDoc(doc(db, path), { isRead: true }));
        await assertFails(deleteDoc(doc(db, path)));
      }
      await assertFails(updateDoc(doc(db, `users/${actorId}`), { displayName: 'Restored' }));
      await assertFails(updateDoc(doc(db, `users/${actorId}`), { dataScope: 'live' }));
      await assertFails(setDoc(doc(db, 'settings/restored'), { enabled: true }));
    });

    it('hides restored TEST records from LIVE accounts, administrators and guests', async () => {
      await seedBackup();
      const clients = [
        testEnv.authenticatedContext(OWNER_ID).firestore(),
        testEnv.authenticatedContext(USER_ID).firestore(),
        testEnv.unauthenticatedContext().firestore(),
      ];
      for (const db of clients) {
        for (const path of [`users/${actorId}`, walletPath, ...mechanism, ...records])
          await assertFails(getDoc(doc(db, path)));
        for (const path of mechanism) {
          await assertFails(setDoc(doc(db, path), { revision: 2 }));
          await assertFails(deleteDoc(doc(db, path)));
        }
        for (const name of ['test_actors', 'test_actor_assignments', 'test_sessions'])
          await assertFails(getDocs(collection(db, name)));
      }
      const [admin, coach] = clients;
      for (const path of records.slice(0, 5))
        await assertFails(updateDoc(doc(admin, path), { dataScope: 'live' }));
      // The same LIVE paths keep working next to the restored records.
      await assertSucceeds(getDoc(doc(admin, 'client_read_runtime/live/collections/courses')));
      await assertSucceeds(getDoc(doc(coach, 'instructor_lesson_revenue/state')));
      await assertSucceeds(
        getDoc(doc(coach, 'instructor_lesson_revenue/live/instructors/coach_restored'))
      );
      for (const db of clients) await assertSucceeds(getDoc(doc(db, 'courses/live')));
    });
  });

  it('does not treat a self-declared TEST Account as server assignment', async () => {
    await seedData(async (c) => {
      await setDoc(doc(c.firestore(), `users/${actorId}`), account(actorId, 'test'));
      await setDoc(doc(c.firestore(), walletPath), wallet('test', sessionId));
    });
    await assertFails(getDoc(doc(testEnv.authenticatedContext(actorId).firestore(), walletPath)));
  });

  it.each(['live', 'test'])(
    'keeps deferred TEST chat unreachable even through admin and owner guards (%s principal)',
    async (scope) => {
      await seedData(async (c) => {
        const db = c.firestore();
        await setDoc(doc(db, `users/${actorId}`), { ...account(actorId, scope), role: 'admin' });
        await setDoc(doc(db, 'bookings/scoped_chat'), {
          userId: actorId,
          instructorId: 'coach',
          status: 'confirmed',
          dataScope: 'test',
          testSessionId: sessionId,
        });
        await setDoc(doc(db, 'bookings/scoped_chat/verified_chat_messages/known_message'), {
          senderId: actorId,
          text: 'private',
        });
      });
      const db = testEnv.authenticatedContext(actorId).firestore();
      const message = doc(db, 'bookings/scoped_chat/verified_chat_messages/known_message');
      await assertFails(getDoc(message));
      await assertFails(getDocs(collection(db, 'bookings/scoped_chat/verified_chat_messages')));
      await assertFails(updateDoc(message, { isHomework: true }));
      await assertFails(
        setDoc(doc(db, 'bookings/scoped_chat/verified_chat_messages/new_message'), {
          senderId: actorId,
          text: 'new',
        })
      );
    }
  );

  it('revokes LIVE chat access on disable and authoritative TEST identity stamping', async () => {
    await seedData(async (c) => {
      const db = c.firestore();
      await setDoc(doc(db, `users/${actorId}`), account(actorId));
      await setDoc(doc(db, 'bookings/live_chat'), {
        userId: actorId,
        instructorId: 'coach',
        status: 'confirmed',
      });
      await setDoc(doc(db, 'bookings/live_chat/verified_chat_messages/message'), {
        senderId: actorId,
        text: 'hello',
      });
    });
    const db = testEnv.authenticatedContext(actorId).firestore();
    const path = 'bookings/live_chat/verified_chat_messages/message';
    await assertSucceeds(getDoc(doc(db, path)));
    await assertSucceeds(getDocs(collection(db, 'bookings/live_chat/verified_chat_messages')));
    await seedData(async (c) =>
      updateDoc(doc(c.firestore(), `users/${actorId}`), { lifecycle: { status: 'disabled' } })
    );
    await assertFails(getDoc(doc(db, path)));
    await seedData(async (c) => {
      await updateDoc(doc(c.firestore(), `users/${actorId}`), {
        lifecycle: { status: 'active' },
        dataScope: 'test',
      });
      await setDoc(doc(c.firestore(), `test_actors/${actorId}`), { allowed: false });
    });
    await assertFails(getDoc(doc(db, path)));
  });

  it('routes eight-participant chat reads through server authorization without exhausting the Rules budget', async () => {
    const ids = Array.from({ length: 8 }, (_, index) => `participant_security_${index}`);
    await seedData(async (c) => {
      const db = c.firestore();
      await setDoc(doc(db, `users/${actorId}`), account(actorId));
      const booking = canonicalVictimBooking();
      await setDoc(
        doc(db, 'bookings/eight_person_chat'),
        BookingSchema.parse({
          ...booking,
          party: { kind: 'family_group', participantIds: ids },
          occurrence: {
            ...booking.occurrence,
            serviceParty: { ...booking.occurrence.serviceParty, participantIds: ids },
          },
        })
      );
      for (const [index, participantId] of ids.entries()) {
        await setDoc(doc(db, `participant_management_active_owner/${participantId}`), {
          participantId,
          accountId: index === 7 ? actorId : OTHER_USER_ID,
        });
      }
      await setDoc(doc(db, 'bookings/eight_person_chat/verified_chat_messages/message'), {
        senderId: OTHER_USER_ID,
        text: 'hello',
      });
    });
    await assertFails(
      getDoc(
        doc(
          testEnv.authenticatedContext(actorId).firestore(),
          'bookings/eight_person_chat/verified_chat_messages/message'
        )
      )
    );
  });

  it.each(['parent', 'instructor', 'administrator'])(
    'denies canonical TEST chat via a %s relationship and collectionGroup',
    async (kind) => {
      await seedData(async (c) => {
        const db = c.firestore();
        const booking = canonicalVictimBooking();
        await setDoc(doc(db, `users/${actorId}`), {
          ...account(actorId),
          ...(kind === 'administrator' ? { role: 'admin' } : {}),
          ...(kind === 'instructor' ? { instructorId: booking.occurrence.instructorId } : {}),
        });
        await setDoc(doc(db, 'bookings/canonical_test_chat'), {
          ...booking,
          dataScope: 'test',
          testSessionId: sessionId,
        });
        await setDoc(
          doc(db, `participant_management_active_owner/${booking.party.participantIds[0]}`),
          { accountId: actorId }
        );
        await setDoc(doc(db, 'bookings/canonical_test_chat/verified_chat_messages/message'), {
          senderId: actorId,
          text: 'private',
        });
      });
      const db = testEnv.authenticatedContext(actorId).firestore();
      await assertFails(getDoc(doc(db, 'bookings/canonical_test_chat/verified_chat_messages/message')));
      await assertFails(getDocs(collection(db, 'bookings/canonical_test_chat/verified_chat_messages')));
      await assertFails(getDocs(collectionGroup(db, 'verified_chat_messages')));
      await assertFails(getDocs(collectionGroup(db, 'courses')));
    }
  );

  it.each([
    ['missing Account', null],
    ['owner-only', { ...account(actorId), systemRole: 'owner' }],
    ['legacy admin', { uid: actorId, role: 'admin' }],
    ['unknown role', { ...account(actorId), role: 'operator' }],
    ['unknown status', { ...account(actorId), role: 'admin', lifecycle: { status: 'unknown' } }],
    ['disabled admin', { ...account(actorId), role: 'admin', lifecycle: { status: 'disabled' } }],
    ['mismatched Account', { ...account(actorId), accountId: OTHER_USER_ID, role: 'admin' }],
  ])(
    'denies administrative reads/writes for %s even with privileged custom claims',
    async (_label, profile) => {
      if (profile)
        await seedData(async (c) => setDoc(doc(c.firestore(), `users/${actorId}`), profile));
      const db = testEnv
        .authenticatedContext(actorId, { admin: true, role: 'admin', systemRole: 'owner' })
        .firestore();
      await assertFails(getDocs(collection(db, 'users')));
      await assertFails(setDoc(doc(db, 'settings/security_setting'), { enabled: true }));
    }
  );

  it('accepts a canonical admin without owner role and rechecks demotion on the same client', async () => {
    await seedData(async (c) =>
      setDoc(doc(c.firestore(), `users/${actorId}`), { ...account(actorId), role: 'admin' })
    );
    const db = testEnv.authenticatedContext(actorId).firestore();
    await assertFails(getDocs(collection(db, 'users')));
    await assertSucceeds(setDoc(doc(db, 'settings/security_setting'), { enabled: true }));
    await seedData(async (c) =>
      updateDoc(doc(c.firestore(), `users/${actorId}`), { role: 'user' })
    );
    await assertFails(getDocs(collection(db, 'users')));
    await assertFails(updateDoc(doc(db, 'settings/security_setting'), { enabled: false }));
  });

  it('keeps the exact own-UID bootstrap read while denying legacy protected access', async () => {
    const db = testEnv.authenticatedContext(actorId).firestore();
    await assertSucceeds(getDoc(doc(db, `users/${actorId}`)));
    await seedData(async (c) => {
      await setDoc(doc(c.firestore(), `users/${actorId}`), {
        uid: actorId,
        role: 'user',
        dataScope: 'live',
      });
      await setDoc(doc(c.firestore(), walletPath), wallet());
    });
    await assertSucceeds(getDoc(doc(db, `users/${actorId}`)));
    await assertFails(getDoc(doc(db, walletPath)));
    await assertFails(getDocs(collection(db, 'users')));
  });
});

function canonicalVictimBooking() {
  const bookingId = BookingIdSchema.parse(CANONICAL_VICTIM_BOOKING_ID);
  const occurrenceId = OccurrenceIdSchema.parse('occurrence_security_rule_01');
  const participantId = ParticipantIdSchema.parse('participant_security_rule_01');
  const instructorId = InstructorIdSchema.parse('instructor_security_rule_01');
  const correlationId = CorrelationIdSchema.parse('correlation_security_rule_01');
  const startsAt = timestampFromDate(new Date('2026-12-01T09:00:00.000Z'));
  const endsAt = timestampFromDate(new Date('2026-12-01T10:00:00.000Z'));
  const createdAt = timestampFromDate(new Date('2026-11-01T00:00:00.000Z'));

  return BookingSchema.parse({
    bookingId,
    attribution: {
      bookingOrigin: 'admin',
      bookedBy: { kind: 'account', accountId: OTHER_USER_ID },
    },
    party: { kind: 'individual', participantIds: [participantId] },
    occurrence: {
      occurrenceId,
      instructorId,
      interval: { startsAt, endsAt },
      timeZone: 'Asia/Qyzylorda',
      scheduleRevision: 1,
      serviceParty: { participantIds: [participantId], frozenAt: startsAt },
    },
    lifecycle: { status: 'confirmed' },
    paymentId: paymentIdFromBookingId(bookingId),
    revision: 1,
    createdAt,
    updatedAt: createdAt,
    audit: {
      createdByCommandId: 'seed',
      lastChangedByCommandId: 'seed',
      correlationId,
    },
  });
}

async function bookingReadOutcome(operation: Promise<unknown>): Promise<string> {
  try {
    const result = await operation;
    if (typeof result === 'object' && result !== null && 'size' in result) {
      return `ALLOW(${String(result.size)})`;
    }
    return 'ALLOW';
  } catch {
    return 'DENY';
  }
}

describe('/users self-service profile creation', () => {
  const uid = 'verified-signup';
  const email = 'signup@example.com';
  const profile = { uid, email, displayName: 'New user', role: 'user', dataScope: 'live' };

  it('allows a verified token to create its own profile with matching UID and email', async () => {
    const db = testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    await assertSucceeds(setDoc(doc(db, 'users', uid), profile));
  });

  it.each([false, undefined])(
    'denies profile creation with email_verified=%s',
    async (verified) => {
      const db = testEnv
        .authenticatedContext(uid, {
          email,
          ...(verified === undefined ? {} : { email_verified: verified }),
        })
        .firestore();
      await assertFails(setDoc(doc(db, 'users', uid), profile));
    }
  );

  it('denies a verified token creating a profile under another UID', async () => {
    const db = testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'users', OTHER_USER_ID), { ...profile, uid: OTHER_USER_ID }));
  });

  it('denies a mismatched document UID even with a verified token', async () => {
    const db = testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'users', uid), { ...profile, uid: OTHER_USER_ID }));
  });

  it('denies a mismatched email even with a verified token', async () => {
    const db = testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'users', uid), { ...profile, email: 'other@example.com' }));
  });

  it.each([
    { role: 'admin' },
    { systemRole: 'owner' },
    { claimedByAccountId: uid },
    { instructorId: 'instructor-forged' },
    { isInstructor: true },
    { lifecycle: { status: 'active' } },
    { accountId: uid },
    { revision: 1 },
    { audit: {} },
    { level: 1 },
    { skillScores: { carving: 1 } },
    { skillComments: { carving: 'Forged' } },
    { balanceUSD: 100 },
    { walletBalances: { KZT: 100 } },
    { pendingWalletCredit: 100 },
    { lastRefundBookingId: 'booking-forged' },
  ])('denies authority or money fields on verified signup: %j', async (forged) => {
    const db = testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'users', uid), { ...profile, ...forged }));
  });
});

describe('/users account reads', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(doc(db, 'users', OTHER_USER_ID), {
        ...userProfile(OTHER_USER_ID, 'other@example.com'),
        phoneNumber: '+77000000000',
      });
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com'),
        instructorId: 'instructor-1',
      });
    });
  });

  it('denies an instructor other account documents', async () => {
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    await assertSucceeds(getDoc(doc(instructorDb, 'users', INSTRUCTOR_USER_ID)));
    await assertFails(getDoc(doc(instructorDb, 'users', OTHER_USER_ID)));
    await assertFails(getDoc(doc(instructorDb, 'users', USER_ID)));
  });

  it('denies an instructor arbitrary users listing', async () => {
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    await assertFails(getDocs(collection(instructorDb, 'users')));
  });

  it('preserves owner and admin account reads', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const adminDb = testEnv.authenticatedContext(ADMIN_ID).firestore();
    await assertSucceeds(getDoc(doc(ownerDb, 'users', USER_ID)));
    await assertSucceeds(getDoc(doc(adminDb, 'users', OTHER_USER_ID)));
    await assertFails(getDocs(collection(adminDb, 'users')));
  });
});

describe('protected guest contact evidence', () => {
  it('denies direct reads and writes to public, client, instructor, and admin client SDKs', async () => {
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'guest_contacts', 'booking_booking-1'), {
        subject: { kind: 'booking', bookingId: 'booking-1' },
        phone: '+7 701 123 45 67',
        email: 'guest@example.com',
      });
    });
    for (const context of [
      testEnv.unauthenticatedContext(),
      testEnv.authenticatedContext(USER_ID),
      testEnv.authenticatedContext(INSTRUCTOR_USER_ID),
      testEnv.authenticatedContext(ADMIN_ID),
    ]) {
      const db = context.firestore();
      await assertFails(getDoc(doc(db, 'guest_contacts', 'booking_booking-1')));
      await assertFails(getDocs(collection(db, 'guest_contacts')));
      await assertFails(setDoc(doc(db, 'guest_contacts', 'booking_new'), { phone: '1' }));
    }
  });
});

describe('guest reservation admission guards', () => {
  it('denies direct reads and writes for every client role', async () => {
    for (const context of [
      testEnv.unauthenticatedContext(),
      testEnv.authenticatedContext(USER_ID),
      testEnv.authenticatedContext(INSTRUCTOR_USER_ID),
      testEnv.authenticatedContext(ADMIN_ID),
    ]) {
      const db = context.firestore();
      const guard = doc(db, 'guest_reservation_admission', 'lesson_actor');
      await assertFails(getDoc(guard));
      await assertFails(getDocs(collection(db, 'guest_reservation_admission')));
      await assertFails(setDoc(guard, { reservationPaths: [] }));
    }
  });
});

describe('canonical instructor reviews', () => {
  it('denies every client mutation of legacy and canonical review authority', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'reviews', 'legacy-review-1'), {
        userId: USER_ID,
        instructorId: 'instructor-1',
        rating: 5,
        comment: 'Legacy',
      });
      await setDoc(doc(db, 'instructor_reviews', 'canonical-review-1'), {
        reviewId: 'canonical-review-1',
      });
      await setDoc(doc(db, 'instructor_rating_summaries', 'instructor-1'), {
        instructorId: 'instructor-1',
        reviewsCount: 1,
        rating: 5,
      });
    });

    await assertFails(
      setDoc(doc(userDb, 'reviews', 'legacy-review-new'), {
        userId: USER_ID,
        instructorId: 'instructor-1',
        rating: 5,
        comment: 'No longer authoritative',
      })
    );
    await assertFails(updateDoc(doc(userDb, 'reviews', 'legacy-review-1'), { rating: 4 }));
    await assertFails(deleteDoc(doc(userDb, 'reviews', 'legacy-review-1')));
    await assertFails(
      setDoc(doc(userDb, 'instructor_reviews', 'canonical-review-new'), {
        reviewId: 'canonical-review-new',
      })
    );
    await assertFails(
      updateDoc(doc(userDb, 'instructor_rating_summaries', 'instructor-1'), {
        rating: 1,
        reviewsCount: 99,
      })
    );
    await assertFails(getDoc(doc(userDb, 'reviews', 'legacy-review-1')));
    await assertFails(getDoc(doc(userDb, 'instructor_reviews', 'canonical-review-1')));
    await assertFails(getDoc(doc(userDb, 'instructor_rating_summaries', 'instructor-1')));
  });
});

async function seedData(callback: (context: RulesTestContext) => Promise<void>) {
  await testEnv.withSecurityRulesDisabled(callback);
}

beforeAll(async () => {
  testEnv = await initializeEmulatorTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: '127.0.0.1',
      port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(':').at(-1) ?? 8080),
      rules: readRepoFile('firestore.rules'),
    },
  });
}, 30_000);

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedData(async (context) => {
    for (const uid of [USER_ID, OTHER_USER_ID]) {
      await setDoc(doc(context.firestore(), 'users', uid), userProfile(uid, `${uid}@example.com`));
    }
    await setDoc(
      doc(context.firestore(), 'users', OWNER_ID),
      userProfile(OWNER_ID, 'owner@example.com', 'admin', 'owner')
    );
  });
});

afterAll(async () => {
  await cleanupEmulatorTestEnvironment(testEnv);
}, 30_000);

describe('bookings', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'instructors', 'instructor-1'), {
        id: 'instructor-1',
        name: 'Instructor',
        specialty: 'ski',
        pricePerHour: 50,
        bio: 'Test instructor',
        avatarUrl: '',
        isAvailable: true,
        rating: 5,
        reviewsCount: 0,
      });
      await setDoc(doc(db, 'bookings', 'booking-1'), {
        id: 'booking-1',
        userId: USER_ID,
        instructorId: 'instructor-1',
        date: '2026-12-01',
        time: '09:00',
        durationHours: 1,
        totalPrice: 50,
        status: 'confirmed',
      });
      await setDoc(doc(db, 'availability_slots', 'booking-1'), {
        bookingId: 'booking-1',
        instructorId: 'instructor-1',
        date: '2026-12-01',
        time: '09:00',
        durationHours: 1,
        slotType: 'lesson',
      });
      await setDoc(doc(db, 'settings', 'availability_slots_migration'), {
        complete: true,
      });
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com'),
        instructorId: 'instructor-1',
      });
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID_2), {
        ...userProfile(INSTRUCTOR_USER_ID_2, 'instructor-2@example.com'),
        instructorId: 'instructor-2',
      });
    });
  });

  it('keeps bookings private and exposes only anonymized availability', async () => {
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const otherDb = testEnv.authenticatedContext(OTHER_USER_ID).firestore();
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();
    const unrelatedInstructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID_2).firestore();
    const adminDb = testEnv.authenticatedContext(OWNER_ID).firestore();

    await assertFails(getDoc(doc(anonymousDb, 'bookings', 'booking-1')));
    await assertFails(getDoc(doc(otherDb, 'bookings', 'booking-1')));
    await assertSucceeds(getDoc(doc(ownerDb, 'bookings', 'booking-1')));
    await assertSucceeds(getDoc(doc(instructorDb, 'bookings', 'booking-1')));
    await assertFails(getDoc(doc(unrelatedInstructorDb, 'bookings', 'booking-1')));
    await assertFails(getDocs(collection(otherDb, 'bookings')));
    await assertFails(
      getDocs(query(collection(ownerDb, 'bookings'), where('userId', '==', USER_ID)))
    );
    await assertFails(
      getDocs(
        query(collection(instructorDb, 'bookings'), where('instructorId', '==', 'instructor-1'))
      )
    );
    await assertFails(getDocs(collection(adminDb, 'bookings')));
    await assertSucceeds(getDoc(doc(anonymousDb, 'availability_slots', 'booking-1')));
    await assertSucceeds(
      getDoc(doc(anonymousDb, 'availability_hour_locks', 'instructor-1__2026-12-01__09:00'))
    );
  });

  it('keeps canonical Booking reads private when the availability migration is missing or incomplete', async () => {
    await seedData(async (context) => {
      await setDoc(
        doc(context.firestore(), 'bookings', CANONICAL_VICTIM_BOOKING_ID),
        canonicalVictimBooking()
      );
    });

    const states = [
      { name: 'missing', document: undefined },
      { name: 'false', document: { complete: false } },
      { name: 'missing complete field', document: {} },
      { name: 'null', document: { complete: null } },
      { name: 'wrong type', document: { complete: 'true' } },
      { name: 'true', document: { complete: true } },
    ] as const;
    const attackerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();
    const unrelatedInstructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID_2).firestore();
    const adminDb = testEnv.authenticatedContext(OWNER_ID).firestore();
    const results: Record<string, Record<string, string>> = {};

    for (const state of states) {
      await seedData(async (context) => {
        const migrationRef = doc(context.firestore(), 'settings', 'availability_slots_migration');
        if (state.document === undefined) {
          await deleteDoc(migrationRef);
        } else {
          await setDoc(migrationRef, state.document);
        }
      });

      results[state.name] = {
        attackerGet: await bookingReadOutcome(
          getDoc(doc(attackerDb, 'bookings', CANONICAL_VICTIM_BOOKING_ID))
        ),
        attackerList: await bookingReadOutcome(getDocs(collection(attackerDb, 'bookings'))),
        anonymousGet: await bookingReadOutcome(
          getDoc(doc(anonymousDb, 'bookings', CANONICAL_VICTIM_BOOKING_ID))
        ),
        ownerGet: await bookingReadOutcome(getDoc(doc(ownerDb, 'bookings', 'booking-1'))),
        assignedInstructorGet: await bookingReadOutcome(
          getDoc(doc(instructorDb, 'bookings', 'booking-1'))
        ),
        unrelatedInstructorGet: await bookingReadOutcome(
          getDoc(doc(unrelatedInstructorDb, 'bookings', 'booking-1'))
        ),
        adminGet: await bookingReadOutcome(
          getDoc(doc(adminDb, 'bookings', CANONICAL_VICTIM_BOOKING_ID))
        ),
        adminList: await bookingReadOutcome(getDocs(collection(adminDb, 'bookings'))),
      };
    }

    const deniedState = {
      attackerGet: 'DENY',
      attackerList: 'DENY',
      anonymousGet: 'DENY',
      ownerGet: 'ALLOW',
      assignedInstructorGet: 'ALLOW',
      unrelatedInstructorGet: 'DENY',
      adminGet: 'ALLOW',
      adminList: 'DENY',
    };
    expect(results).toEqual(Object.fromEntries(states.map(({ name }) => [name, deniedState])));
  });

  it('rejects anonymous guest booking creates because they belong to Callables', async () => {
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const bookingRef = doc(anonymousDb, 'bookings', 'guest_book_test_1');
    const slotRef = doc(anonymousDb, 'availability_slots', 'guest_book_test_1');
    const guestBooking = {
      id: 'guest_book_test_1',
      userId: 'guest_1234567890',
      instructorId: 'instructor-1',
      instructorName: 'Instructor',
      instructorAvatar: '',
      date: '2026-12-02',
      time: '14:00',
      durationHours: 2,
      totalPrice: 100,
      status: 'pending',
      difficulty: 'beginner',
      isGuest: true,
      guestName: 'Walk-in Guest',
      guestPhone: '+1234567890',
      guestEmail: 'guest@example.com',
    };

    const createBatch = writeBatch(anonymousDb);
    createBatch.set(bookingRef, guestBooking);
    addHourLocksToBatch(createBatch, anonymousDb, guestBooking);
    createBatch.set(slotRef, {
      bookingId: 'guest_book_test_1',
      instructorId: 'instructor-1',
      date: '2026-12-02',
      time: '14:00',
      durationHours: 2,
      slotType: 'lesson',
    });

    await assertFails(createBatch.commit());
  });

  it('rejects anonymous guest course enrollment requests', async () => {
    const anonymousDb = testEnv.unauthenticatedContext().firestore();

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'courses', 'course-guest-1'), {
        id: 'course-guest-1',
        title: 'Guest Course',
        duration: '5 days',
        description: 'Test course',
        dates: '01.12.2026',
        totalSeats: 10,
        availableSeats: 5,
        price: 250,
        bgImageUrl: '',
      });
    });

    const guestCourseBooking = {
      id: 'guest_course_test_1',
      userId: 'guest_1234567890',
      courseId: 'course-guest-1',
      instructorId: 'course_course-guest-1',
      instructorName: 'Group Course Request',
      instructorAvatar: '',
      date: '01.12.2026',
      time: 'Group schedule',
      durationHours: 10,
      totalPrice: 250,
      status: 'pending',
      difficulty: 'intermediate',
      isGuest: true,
      guestName: 'Walk-in Guest',
      guestPhone: '+1234567890',
      guestEmail: 'guest@example.com',
      notes: 'Guest course request',
    };

    await assertFails(
      setDoc(doc(anonymousDb, 'bookings', guestCourseBooking.id), guestCourseBooking)
    );
  });

  it('requires lesson bookings and availability slots to change atomically', async () => {
    const db = testEnv.authenticatedContext(USER_ID).firestore();
    const bookingRef = doc(db, 'bookings', 'booking-2');
    const slotRef = doc(db, 'availability_slots', 'booking-2');
    const confirmedBooking = {
      id: 'booking-2',
      userId: USER_ID,
      instructorId: 'instructor-1',
      instructorName: 'Instructor',
      instructorAvatar: '',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      totalPrice: 100,
      status: 'confirmed',
      difficulty: 'beginner',
    };
    const pendingBooking = { ...confirmedBooking, status: 'pending' };

    await assertFails(setDoc(bookingRef, confirmedBooking));

    const confirmedCreateBatch = writeBatch(db);
    confirmedCreateBatch.set(bookingRef, confirmedBooking);
    addHourLocksToBatch(confirmedCreateBatch, db, confirmedBooking);
    confirmedCreateBatch.set(slotRef, {
      bookingId: 'booking-2',
      instructorId: 'instructor-1',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      slotType: 'lesson',
    });
    await assertFails(confirmedCreateBatch.commit());

    await assertFails(setDoc(bookingRef, pendingBooking));

    const createBatch = writeBatch(db);
    createBatch.set(bookingRef, pendingBooking);
    addHourLocksToBatch(createBatch, db, pendingBooking);
    createBatch.set(slotRef, {
      bookingId: 'booking-2',
      instructorId: 'instructor-1',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      slotType: 'lesson',
    });
    await assertFails(createBatch.commit());

    await seedData(async (context) => {
      const seedDb = context.firestore();
      const seedBatch = writeBatch(seedDb);
      seedBatch.set(doc(seedDb, 'bookings', 'booking-2'), pendingBooking);
      addHourLocksToBatch(seedBatch, seedDb, pendingBooking);
      seedBatch.set(doc(seedDb, 'availability_slots', 'booking-2'), {
        bookingId: 'booking-2',
        instructorId: 'instructor-1',
        date: '2026-12-02',
        time: '10:00',
        durationHours: 2,
        slotType: 'lesson',
      });
      await seedBatch.commit();
    });

    await assertFails(updateDoc(bookingRef, { date: '2026-12-03' }));

    const rescheduleBatch = writeBatch(db);
    rescheduleBatch.update(bookingRef, { date: '2026-12-03' });
    rescheduleBatch.update(slotRef, { date: '2026-12-03' });
    rescheduleBatch.delete(doc(db, 'availability_hour_locks', 'instructor-1__2026-12-02__10:00'));
    rescheduleBatch.delete(doc(db, 'availability_hour_locks', 'instructor-1__2026-12-02__11:00'));
    rescheduleBatch.set(doc(db, 'availability_hour_locks', 'instructor-1__2026-12-03__10:00'), {
      instructorId: 'instructor-1',
      date: '2026-12-03',
      time: '10:00',
      bookingId: 'booking-2',
    });
    rescheduleBatch.set(doc(db, 'availability_hour_locks', 'instructor-1__2026-12-03__11:00'), {
      instructorId: 'instructor-1',
      date: '2026-12-03',
      time: '11:00',
      bookingId: 'booking-2',
    });
    await assertFails(rescheduleBatch.commit());

    const cancelBatch = writeBatch(db);
    cancelBatch.update(bookingRef, { status: 'cancelled' });
    cancelBatch.delete(slotRef);
    await assertFails(cancelBatch.commit());
  });

  it('rejects lesson bookings with a manipulated totalPrice', async () => {
    const db = testEnv.authenticatedContext(USER_ID).firestore();
    const bookingRef = doc(db, 'bookings', 'booking-tampered');
    const slotRef = doc(db, 'availability_slots', 'booking-tampered');
    const booking = {
      id: 'booking-tampered',
      userId: USER_ID,
      instructorId: 'instructor-1',
      instructorName: 'Instructor',
      instructorAvatar: '',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      totalPrice: 0,
      status: 'confirmed',
      difficulty: 'beginner',
    };

    const createBatch = writeBatch(db);
    createBatch.set(bookingRef, booking);
    createBatch.set(slotRef, {
      bookingId: 'booking-tampered',
      instructorId: 'instructor-1',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      slotType: 'lesson',
    });
    await assertFails(createBatch.commit());
  });

  it('rejects availability slots without a matching hour lock', async () => {
    const db = testEnv.authenticatedContext(USER_ID).firestore();
    const bookingRef = doc(db, 'bookings', 'booking-no-lock');
    const slotRef = doc(db, 'availability_slots', 'booking-no-lock');
    const booking = {
      id: 'booking-no-lock',
      userId: USER_ID,
      instructorId: 'instructor-1',
      instructorName: 'Instructor',
      instructorAvatar: '',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      totalPrice: 100,
      status: 'confirmed',
      difficulty: 'beginner',
    };

    const createBatch = writeBatch(db);
    createBatch.set(bookingRef, booking);
    createBatch.set(slotRef, {
      bookingId: 'booking-no-lock',
      instructorId: 'instructor-1',
      date: '2026-12-02',
      time: '10:00',
      durationHours: 2,
      slotType: 'lesson',
    });
    await assertFails(createBatch.commit());
  });

  it('rejects client lifecycle status changes that belong to Callables', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();
    const adminDb = testEnv.authenticatedContext(OWNER_ID).firestore();
    const otherDb = testEnv.authenticatedContext(OTHER_USER_ID).firestore();
    const bookingRef = doc(ownerDb, 'bookings', 'booking-1');

    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', 'booking-pending'), {
        id: 'booking-pending',
        userId: USER_ID,
        instructorId: 'instructor-1',
        date: '2026-12-04',
        time: '09:00',
        durationHours: 1,
        totalPrice: 50,
        status: 'pending',
      });
      await setDoc(doc(db, 'availability_slots', 'booking-pending'), {
        bookingId: 'booking-pending',
        instructorId: 'instructor-1',
        date: '2026-12-04',
        time: '09:00',
        durationHours: 1,
        slotType: 'lesson',
      });
      await setDoc(doc(db, 'bookings', 'guest_status_lock'), {
        id: 'guest_status_lock',
        userId: 'guest_lock',
        instructorId: 'instructor-1',
        date: '2026-12-05',
        time: '09:00',
        durationHours: 1,
        totalPrice: 50,
        status: 'pending',
        isGuest: true,
      });
    });

    await assertFails(updateDoc(bookingRef, { status: 'pending_cancellation' }));
    await assertFails(updateDoc(bookingRef, { status: 'completed' }));
    await assertFails(updateDoc(bookingRef, { cancellationReason: 'changed plans' }));
    await assertFails(
      updateDoc(doc(ownerDb, 'bookings', 'booking-pending'), { status: 'confirmed' })
    );
    await assertFails(
      updateDoc(doc(instructorDb, 'bookings', 'booking-pending'), { status: 'confirmed' })
    );
    await assertFails(updateDoc(doc(adminDb, 'bookings', 'booking-1'), { status: 'completed' }));
    await assertFails(
      updateDoc(doc(adminDb, 'bookings', 'guest_status_lock'), { status: 'confirmed' })
    );
    await assertFails(
      updateDoc(doc(otherDb, 'bookings', 'guest_status_lock'), { date: '2026-12-06' })
    );
    await assertFails(updateDoc(doc(adminDb, 'bookings', 'booking-1'), { date: '2026-12-08' }));
    await assertFails(deleteDoc(bookingRef));
  });

  it('denies leftover recommendation-only booking field writes', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();

    await assertFails(
      updateDoc(doc(ownerDb, 'bookings', 'booking-1'), {
        completedRecommendationIds: ['rec-1'],
      })
    );
    await assertFails(
      updateDoc(doc(instructorDb, 'bookings', 'booking-1'), {
        recommendations: [{ id: 'rec-1', text: 'Practice carving' }],
      })
    );
  });

  it('denies Admin client deletion of authoritative bookings and messages', async () => {
    const adminDb = testEnv.authenticatedContext(OWNER_ID).firestore();
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'bookings', 'booking-1', 'verified_chat_messages', 'message-1'), {
        senderId: ADMIN_ID,
        text: 'Protected history',
      });
    });

    await assertFails(deleteDoc(doc(adminDb, 'bookings', 'booking-1', 'verified_chat_messages', 'message-1')));
    await assertFails(deleteDoc(doc(adminDb, 'bookings', 'booking-1')));
    await assertSucceeds(getDoc(doc(adminDb, 'bookings', 'booking-1')));
  });

  it('preserves owner deletion of an eligible cancelled Course booking', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const bookingId = `booking_course_${USER_ID}_course-legacy`;
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'bookings', bookingId), {
        id: bookingId,
        userId: USER_ID,
        courseId: 'course-legacy',
        instructorId: 'course_course-legacy',
        status: 'cancelled',
      });
    });

    await assertSucceeds(deleteDoc(doc(ownerDb, 'bookings', bookingId)));
  });
});

describe('user profiles and roles', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', OTHER_USER_ID),
        userProfile(OTHER_USER_ID, 'other@example.com')
      );
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(doc(db, 'settings', 'starter_credit'), { amountKzt: 250 });
    });
  });

  it('allows safe self-service fields but blocks self-promotion', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const profileRef = doc(db, 'users', USER_ID);

    await assertSucceeds(updateDoc(profileRef, { avatarUrl: 'https://example.com/avatar.jpg' }));
    await assertFails(updateDoc(profileRef, { role: 'admin' }));
    await assertFails(updateDoc(profileRef, { systemRole: 'owner' }));
  });

  it('blocks direct client balance inflation', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const profileRef = doc(db, 'users', USER_ID);

    await assertFails(updateDoc(profileRef, { balanceUSD: 999999 }));
    await assertFails(updateDoc(profileRef, { balanceUSD: 200 }));
  });

  it('blocks leftover profile money field writes including decreases', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const profileRef = doc(db, 'users', USER_ID);

    await assertFails(updateDoc(profileRef, { balanceUSD: 999999 }));
    await assertFails(updateDoc(profileRef, { balanceUSD: 200 }));
    await assertFails(updateDoc(profileRef, { balanceUSD: 50 }));
  });

  it('blocks client wallet self-credits through pendingWalletCredit staging', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const profileRef = doc(db, 'users', USER_ID);

    await assertFails(updateDoc(profileRef, { pendingWalletCredit: 100 }));
    await assertFails(
      updateDoc(profileRef, {
        balanceUSD: 200,
        pendingWalletCredit: 0,
      })
    );
  });

  it('blocks atomic client wallet credits', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const profileRef = doc(db, 'users', USER_ID);

    await assertFails(
      updateDoc(profileRef, {
        balanceUSD: 150,
        pendingWalletCredit: 0,
      })
    );
  });

  it('denies Admin and system-owner direct monetary profile changes', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();

    await assertFails(updateDoc(doc(adminDb, 'users', OTHER_USER_ID), { balanceUSD: 200 }));
    await assertFails(updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), { balanceUSD: 50 }));
    await assertFails(
      updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), {
        walletBalances: { USD: 200 },
        pendingWalletCredit: 100,
        lastRefundBookingId: 'booking-forged',
      })
    );
  });

  it('keeps the retired starter credit setting readable and denies writes for administrators', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER_ID, { email: 'owner@example.com' }).firestore();
    const ref = doc(ownerDb, 'settings', 'starter_credit');
    await assertFails(setDoc(ref, { amountKzt: 300 }));

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'settings', 'starter_credit'), { amountKzt: 250 });
    });
    const publicDb = testEnv.unauthenticatedContext().firestore();
    expect((await assertSucceeds(getDoc(doc(publicDb, 'settings', 'starter_credit')))).data())
      .toEqual({ amountKzt: 250 });
    await assertFails(updateDoc(ref, { amountKzt: 300 }));
    await assertFails(setDoc(ref, { amountKzt: 0 }));
    await assertFails(deleteDoc(ref));
    await assertSucceeds(setDoc(doc(ownerDb, 'settings', 'instructor_filters'), { enabled: false }));
  });

  it('constrains initial balances and denies Admin delete-recreate bypasses', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const newUserDb = testEnv
      .authenticatedContext('new-user', { email: 'new-user@example.com', email_verified: true })
      .firestore();
    const claimantDb = testEnv
      .authenticatedContext('claimed-auth-uid', {
        email: 'contained@example.com',
        email_verified: true,
      })
      .firestore();
    const clientId = 'client_contained_wallet';
    const clientProfile = {
      ...userProfile(clientId, 'contained@example.com'),
      balanceUSD: 250,
    };

    await assertFails(
      setDoc(doc(ownerDb, 'users', 'client_inflated_wallet'), {
        ...userProfile('client_inflated_wallet', 'inflated@example.com'),
        balanceUSD: 999_999,
      })
    );
    await assertFails(setDoc(doc(ownerDb, 'users', clientId), clientProfile));
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'users', clientId), clientProfile);
    });
    await assertFails(updateDoc(doc(ownerDb, 'users', clientId), { email: 'owner@example.com' }));
    await assertFails(deleteDoc(doc(ownerDb, 'users', clientId)));
    await assertFails(deleteDoc(doc(claimantDb, 'users', clientId)));
    await assertFails(
      setDoc(doc(newUserDb, 'users', 'new-user'), {
        ...userProfile('new-user', 'new-user@example.com'),
        balanceUSD: 999_999,
      })
    );
    await assertSucceeds(
      setDoc(doc(newUserDb, 'users', 'new-user'), {
        uid: 'new-user',
        email: 'new-user@example.com',
        displayName: 'new-user',
        role: 'user',
        avatarUrl: '',
        dataScope: 'live',
      })
    );
  });

  it('denies Admin client ledger creation and deletion', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const ledgerRef = doc(ownerDb, 'wallet_ledger', 'wl_refund_booking-1');

    await assertFails(
      setDoc(ledgerRef, {
        id: 'wl_refund_booking-1',
        userId: USER_ID,
        amount: 100,
        balanceAfter: 200,
        type: 'refund',
        createdAt: '2026-12-01T10:00:00.000Z',
        bookingId: 'booking-1',
        subjectName: 'Coach A',
      })
    );
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'wallet_ledger', 'wl_refund_booking-1'), {
        id: 'wl_refund_booking-1',
        userId: USER_ID,
        amount: 100,
        balanceAfter: 200,
        type: 'refund',
        createdAt: '2026-12-01T10:00:00.000Z',
      });
    });
    await assertFails(deleteDoc(ledgerRef));
  });

  it('allows owner to read own canonical wallet/state but denies peers, admin client reads of others, and all client writes', async () => {
    const walletPath = ['users', USER_ID, 'wallet', 'state'] as const;
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', OTHER_USER_ID),
        userProfile(OTHER_USER_ID, 'other@example.com')
      );
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(doc(db, ...walletPath), {
        accountId: USER_ID,
        currency: 'KZT',
        balance: 50_000,
        revision: 1,
        eventRevision: 1,
        createdAt: { seconds: 1_700_000_000, nanoseconds: 0 },
        updatedAt: { seconds: 1_700_000_000, nanoseconds: 0 },
      });
    });

    const ownerDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const peerDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();

    await assertSucceeds(getDoc(doc(ownerDb, ...walletPath)));
    await assertFails(getDoc(doc(peerDb, ...walletPath)));
    await assertFails(getDoc(doc(adminDb, ...walletPath)));
    await assertFails(
      updateDoc(doc(ownerDb, ...walletPath), {
        balance: 99_000,
      })
    );
    await assertFails(
      setDoc(doc(ownerDb, 'users', USER_ID, 'wallet', 'other'), {
        accountId: USER_ID,
        balance: 1,
      })
    );
  });

  it('denies Admin client guest-wallet mutation while keeping it readable', async () => {
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const guestWalletRef = doc(ownerDb, 'settings', 'guest_wallet');

    await assertFails(setDoc(guestWalletRef, { balanceUSD: 500 }));
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'settings', 'guest_wallet'), { balanceUSD: 100 });
    });
    await assertSucceeds(getDoc(guestWalletRef));
    await assertFails(updateDoc(guestWalletRef, { balanceUSD: 0 }));
  });

  it('denies direct browser access to canonical Wallet, Payment, and MonetaryEvent authority', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', OTHER_USER_ID, 'wallet', 'state'), {
        accountId: OTHER_USER_ID,
        currency: 'KZT',
        balance: 10_000,
        revision: 1,
        eventRevision: 1,
      });
      await setDoc(doc(db, 'payments', 'payment-rules-finance-1'), {
        paymentId: 'payment-rules-finance-1',
        currency: 'KZT',
        revision: 1,
      });
      await setDoc(doc(db, 'monetary_events', 'event-rules-finance-1'), {
        eventId: 'event-rules-finance-1',
        currency: 'KZT',
        walletBalanceDelta: 10_000,
      });
    });

    const walletRef = doc(adminDb, 'users', OTHER_USER_ID, 'wallet', 'state');
    const paymentRef = doc(adminDb, 'payments', 'payment-rules-finance-1');
    const eventRef = doc(adminDb, 'monetary_events', 'event-rules-finance-1');
    await assertFails(getDoc(walletRef));
    await assertFails(getDoc(paymentRef));
    await assertFails(getDoc(eventRef));
    await assertFails(updateDoc(walletRef, { balance: 999_999 }));
    await assertFails(updateDoc(paymentRef, { paidAmount: 999_999 }));
    await assertFails(deleteDoc(eventRef));
    await assertFails(
      setDoc(doc(adminDb, 'monetary_events', 'event-rules-forged'), {
        eventId: 'event-rules-forged',
        walletBalanceDelta: 999_999,
      })
    );
  });

  it('keeps MonetaryEvent reads server-only even for an own-account filtered query', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID).firestore();
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'monetary_events', 'own-wallet-event'), {
        walletAccountId: USER_ID,
        walletBalanceDelta: 1000,
      });
    });
    await assertFails(getDoc(doc(userDb, 'monetary_events', 'own-wallet-event')));
    await assertFails(
      getDocs(
        query(
          collection(userDb, 'monetary_events'),
          where('walletAccountId', '==', USER_ID),
          limit(30)
        )
      )
    );
    await assertFails(
      getDocs(
        query(
          collection(userDb, 'monetary_events'),
          where('walletAccountId', '==', OTHER_USER_ID),
          limit(30)
        )
      )
    );
  });

  it('blocks users from appending wallet ledger entries for other users', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();

    await assertFails(
      setDoc(doc(userDb, 'wallet_ledger', 'wl_refund_booking-1'), {
        id: 'wl_refund_booking-1',
        userId: OTHER_USER_ID,
        amount: 100,
        balanceAfter: 200,
        type: 'refund',
        createdAt: '2026-12-01T10:00:00.000Z',
      })
    );
  });

  it('blocks client wallet top-up ledger entries', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();

    await assertFails(
      setDoc(doc(userDb, 'wallet_ledger', 'wl_top_up_manual'), {
        id: 'wl_top_up_manual',
        userId: USER_ID,
        amount: 100,
        balanceAfter: 200,
        type: 'top_up',
        createdAt: '2026-12-01T10:00:00.000Z',
      })
    );
  });

  it('rejects client payment ledger writes tied to a booking create', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const bookingId = `booking_course_${USER_ID}_course-ledger`;

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'courses', 'course-ledger'), {
        title: 'Course',
        totalSeats: 5,
        availableSeats: 5,
        price: 100,
      });
    });

    await assertFails(
      runTransaction(userDb, async (transaction) => {
        transaction.set(doc(userDb, 'bookings', bookingId), {
          id: bookingId,
          userId: USER_ID,
          courseId: 'course-ledger',
          instructorId: 'course_course-ledger',
          instructorName: 'Course',
          instructorAvatar: '',
          date: '2026-12-02',
          time: '10:00',
          durationHours: 2,
          totalPrice: 100,
          status: 'confirmed',
          difficulty: 'intermediate',
        });
        transaction.set(doc(userDb, 'wallet_ledger', `wl_course_payment_${bookingId}`), {
          id: `wl_course_payment_${bookingId}`,
          userId: USER_ID,
          amount: -100,
          balanceAfter: 0,
          type: 'course_payment',
          bookingId,
          createdAt: '2026-12-01T10:00:00.000Z',
        });
      })
    );
  });

  it('denies Admin and Owner client role mutation; role changes are command-only', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();

    await assertFails(updateDoc(doc(adminDb, 'users', OTHER_USER_ID), { role: 'admin' }));
    await assertFails(updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), { role: 'admin' }));
  });
});

describe('T32.8A identity authority containment', () => {
  const catalogId = 'instructor-catalog-1';
  const participantId = 'participant-identity-1';
  const managementId = 'management-identity-1';
  const blockId = 'block-identity-1';
  const relationshipId = 'relationship-identity-1';

  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), {
        ...userProfile(USER_ID, 'user@example.com'),
        lifecycle: { status: 'active' },
        revision: 1,
      });
      await setDoc(doc(db, 'users', OTHER_USER_ID), {
        ...userProfile(OTHER_USER_ID, 'other@example.com'),
        lifecycle: { status: 'active' },
        revision: 1,
      });
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com'),
        instructorId: catalogId,
        isInstructor: true,
      });
      await setDoc(doc(db, 'instructors', catalogId), {
        id: catalogId,
        instructorId: catalogId,
        name: 'Catalog Coach',
        specialty: 'ski',
        pricePerHour: 50,
        bio: 'Canonical catalog',
        avatarUrl: '',
        isAvailable: true,
        rating: 5,
        reviewsCount: 1,
        phoneNumber: '+10000000000',
        revision: 1,
      });
      await setDoc(doc(db, 'participants', participantId), {
        participantId,
        displayName: 'Dependent',
        lifecycle: { status: 'active' },
        revision: 1,
        management: { kind: 'unmanaged_guest' },
      });
      await setDoc(doc(db, 'participant_management', managementId), {
        participantManagementId: managementId,
        participantId,
        accountId: OTHER_USER_ID,
        authority: 'parent_guardian',
        status: 'active',
        revision: 1,
      });
      await setDoc(doc(db, 'participant_blocks', blockId), {
        participantBlockId: blockId,
        participantId,
        instructorId: catalogId,
        status: 'active',
        revision: 1,
      });
      await setDoc(doc(db, 'instructor_relationships', relationshipId), {
        instructorRelationshipId: relationshipId,
        accountId: INSTRUCTOR_USER_ID,
        instructorId: catalogId,
        status: 'active',
        revision: 1,
      });
      await setDoc(doc(db, 'settings', 'starter_credit'), { amountKzt: 250 });
    });
  });

  it('denies Admin direct disable/enable of Account lifecycle', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const target = doc(adminDb, 'users', OTHER_USER_ID);

    await assertFails(updateDoc(target, { lifecycle: { status: 'disabled' } }));
    await assertFails(
      updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), { lifecycle: { status: 'disabled' } })
    );
    await assertFails(updateDoc(target, { lifecycle: { status: 'active' } }));
  });

  it('denies Owner and Admin client writes of role and systemRole', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();

    await assertFails(updateDoc(doc(adminDb, 'users', OTHER_USER_ID), { role: 'admin' }));
    await assertFails(updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), { role: 'admin' }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { role: 'admin' }));
    await assertFails(updateDoc(doc(adminDb, 'users', OTHER_USER_ID), { systemRole: 'owner' }));
    await assertFails(updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), { systemRole: 'owner' }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { systemRole: 'owner' }));
    await assertFails(
      setDoc(doc(userDb, 'users', USER_ID), {
        ...userProfile(USER_ID, 'user@example.com'),
        systemRole: 'owner',
        balanceUSD: 250,
      })
    );
  });

  it('denies client writes of instructor identity fields on Account', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();

    const forgedDb = testEnv
      .authenticatedContext('user-forged-instructor', { email: 'forged@example.com' })
      .firestore();

    await assertFails(updateDoc(doc(adminDb, 'users', OTHER_USER_ID), { instructorId: catalogId }));
    await assertFails(updateDoc(doc(ownerDb, 'users', OTHER_USER_ID), { isInstructor: true }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { instructorId: catalogId }));
    await assertFails(
      setDoc(doc(forgedDb, 'users', 'user-forged-instructor'), {
        ...userProfile('user-forged-instructor', 'forged@example.com'),
        instructorId: catalogId,
        isInstructor: true,
        balanceUSD: 250,
      })
    );
  });

  it('denies Admin client create/update/delete of Instructor catalog authority', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const catalogRef = doc(adminDb, 'instructors', catalogId);

    await assertFails(
      setDoc(doc(adminDb, 'instructors', 'instructor-forged'), {
        id: 'instructor-forged',
        name: 'Forged',
        isAvailable: true,
        rating: 5,
        reviewsCount: 0,
      })
    );
    await assertFails(updateDoc(catalogRef, { isAvailable: false }));
    await assertFails(updateDoc(catalogRef, { name: 'Hijacked catalog' }));
    await assertFails(updateDoc(doc(ownerDb, 'instructors', catalogId), { pricePerHour: 1 }));
    await assertFails(deleteDoc(catalogRef));
    await assertSucceeds(getDoc(catalogRef));
  });

  it('denies Admin client assign/revoke of ParticipantManagement and archive/block bypass', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();

    await assertFails(
      setDoc(doc(adminDb, 'participant_management', 'management-forged'), {
        participantManagementId: 'management-forged',
        participantId,
        accountId: ADMIN_ID,
        authority: 'parent_guardian',
        status: 'active',
        revision: 1,
      })
    );
    await assertFails(
      updateDoc(doc(adminDb, 'participant_management', managementId), {
        accountId: ADMIN_ID,
        authority: 'self',
        revision: 99,
      })
    );
    await assertFails(deleteDoc(doc(adminDb, 'participant_management', managementId)));
    await assertFails(
      updateDoc(doc(adminDb, 'participants', participantId), { lifecycle: { status: 'archived' } })
    );
    await assertFails(
      updateDoc(doc(ownerDb, 'participants', participantId), { lifecycle: { status: 'active' } })
    );
    await assertFails(updateDoc(doc(adminDb, 'participant_blocks', blockId), { status: 'ended' }));
    await assertFails(
      setDoc(doc(adminDb, 'participant_blocks', 'block-forged'), {
        participantBlockId: 'block-forged',
        status: 'active',
      })
    );
    await assertFails(deleteDoc(doc(adminDb, 'participant_blocks', blockId)));
    await assertFails(
      updateDoc(doc(adminDb, 'instructor_relationships', relationshipId), { status: 'ended' })
    );
    await assertFails(getDoc(doc(adminDb, 'participants', participantId)));
    await assertFails(getDoc(doc(adminDb, 'participant_management', managementId)));
  });

  it('still allows required self-service /users writes and denies identity contact client writes', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const newUserDb = testEnv
      .authenticatedContext('new-identity-user', {
        email: 'new-identity@example.com',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(
      updateDoc(doc(userDb, 'users', USER_ID), {
        displayName: 'Self Service Name',
        avatarUrl: 'https://example.com/self.jpg',
        hideProgressTracking: true,
        dismissedReviewIds: ['booking-review-1'],
      })
    );
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { phoneNumber: '+15551212' }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { balanceUSD: 50 }));
    await assertFails(
      updateDoc(doc(instructorDb, 'users', OTHER_USER_ID), {
        level: 2,
        skillScores: { carving: 4 },
        skillComments: { carving: 'Solid' },
      })
    );
    await assertFails(
      updateDoc(doc(instructorDb, 'instructors', catalogId), { phoneNumber: '+19998887777' })
    );
    await assertFails(
      updateDoc(doc(userDb, 'instructors', catalogId), { rating: 4.5, reviewsCount: 2 })
    );
    await assertSucceeds(
      setDoc(doc(newUserDb, 'users', 'new-identity-user'), {
        uid: 'new-identity-user',
        email: 'new-identity@example.com',
        displayName: 'new-identity-user',
        role: 'user',
        avatarUrl: '',
        isClientActive: true,
        dataScope: 'live',
      })
    );
    await assertFails(
      setDoc(
        doc(
          testEnv
            .authenticatedContext('new-progress-user', { email: 'new-progress@example.com' })
            .firestore(),
          'users',
          'new-progress-user'
        ),
        {
          ...userProfile('new-progress-user', 'new-progress@example.com'),
          isClientActive: true,
          balanceUSD: 250,
          level: 1,
        }
      )
    );
  });

  it('denies client writes of legacy /users progress fields and /participant_progress', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();

    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { level: 3 }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { skillScores: { carving: 4 } }));
    await assertFails(
      updateDoc(doc(userDb, 'users', USER_ID), { skillComments: { carving: 'Nope' } })
    );
    await assertFails(
      setDoc(
        doc(
          testEnv
            .authenticatedContext('signup-progress-user', { email: 'signup-progress@example.com' })
            .firestore(),
          'users',
          'signup-progress-user'
        ),
        {
          ...userProfile('signup-progress-user', 'signup-progress@example.com'),
          isClientActive: true,
          balanceUSD: 250,
          skillScores: { carving: 1 },
          skillComments: { carving: 'Nope' },
        }
      )
    );
    await assertFails(
      updateDoc(doc(userDb, 'users', USER_ID), {
        displayName: 'Nope',
        level: 3,
        skillScores: { carving: 4 },
        skillComments: { carving: 'Nope' },
      })
    );
    await assertFails(
      updateDoc(doc(instructorDb, 'users', USER_ID), {
        level: 2,
        skillScores: { carving: 4 },
        skillComments: { carving: 'Instructor client write' },
      })
    );
    await assertFails(
      setDoc(doc(userDb, 'participant_progress', 'participant-progress-1'), {
        participantId: 'participant-progress-1',
        level: 2,
      })
    );
    await assertFails(getDoc(doc(userDb, 'participant_progress', 'participant-progress-1')));
    for (const clientDb of [userDb, instructorDb, adminDb]) {
      await assertFails(
        setDoc(doc(clientDb, 'participant_progress_events', 'participant-progress-1_1'), {
          participantId: 'participant-progress-1',
          oldLevel: 1,
          newLevel: 4,
        })
      );
      await assertFails(
        getDoc(doc(clientDb, 'participant_progress_events', 'participant-progress-1_1'))
      );
    }

    await assertFails(
      setDoc(doc(adminDb, 'participant_progress', 'participant-progress-1'), {
        participantId: 'participant-progress-1',
        level: 2,
      })
    );
    await assertFails(
      setDoc(doc(userDb, 'course_enrollment_outcome_work', 'enrollment-work-1'), {
        enrollmentId: 'enrollment-work-1',
        status: 'pending',
      })
    );
    await assertFails(getDoc(doc(userDb, 'course_enrollment_outcome_work', 'enrollment-work-1')));
    await assertFails(
      setDoc(doc(adminDb, 'course_enrollment_outcome_work', 'enrollment-work-1'), {
        enrollmentId: 'enrollment-work-1',
        status: 'pending',
      })
    );
    await assertFails(
      setDoc(doc(userDb, 'participant_achievements', 'participant-achievements-1'), {
        participantId: 'participant-achievements-1',
        earned: { first_lesson: { earnedAt: { seconds: 1, nanoseconds: 0 } } },
      })
    );
    await assertFails(
      getDoc(doc(userDb, 'participant_achievements', 'participant-achievements-1'))
    );
    await assertFails(
      setDoc(doc(adminDb, 'participant_achievements', 'participant-achievements-1'), {
        participantId: 'participant-achievements-1',
        earned: { first_lesson: { earnedAt: { seconds: 1, nanoseconds: 0 } } },
      })
    );
    await assertFails(
      setDoc(doc(userDb, 'participant_lesson_feedback', 'feedback-1'), {
        feedbackId: 'feedback-1',
        items: [{ itemId: 'item_1', text: 'Drill' }],
      })
    );
    await assertFails(getDoc(doc(userDb, 'participant_lesson_feedback', 'feedback-1')));
    await assertFails(
      setDoc(doc(adminDb, 'participant_lesson_feedback', 'feedback-1'), {
        feedbackId: 'feedback-1',
        items: [{ itemId: 'item_1', text: 'Drill' }],
      })
    );
    await assertSucceeds(
      updateDoc(doc(userDb, 'users', USER_ID), { displayName: 'Still Writable' })
    );
    await assertSucceeds(updateDoc(doc(userDb, 'users', USER_ID), { hideProgressTracking: true }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { phoneNumber: '+15550009999' }));
  });

  it('allows an active Account to change the approved self presentation subset', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();

    await assertSucceeds(
      updateDoc(doc(userDb, 'users', USER_ID), {
        displayName: 'Active Self Name',
        avatarUrl: 'https://example.com/active.jpg',
        hideProgressTracking: true,
        hasCompletedOnboarding: true,
        todaySkillItemIds: ['skill-1'],
        completedTodayTaskIds: ['task-1'],
        completedTodayDate: '2026-08-31',
        customTodayTasks: [{ id: 'custom-1', title: 'Stretch' }],
        dismissedTodayTaskIds: ['task-2'],
        dismissedReviewIds: ['booking-review-active'],
      })
    );
    await assertSucceeds(
      updateDoc(doc(userDb, 'users', USER_ID), {
        participantTodayChecklists: {
          'participant-self': {
            todaySkillItemIds: ['skill-1'],
            completedTodayTaskIds: ['skill:skill-1'],
            completedTodayDate: '2026-08-31',
            customTodayTasks: [{ id: 'custom-1', text: 'Stretch' }],
            dismissedTodayTaskIds: ['task-2'],
          },
        },
      })
    );
    await assertSucceeds(getDoc(doc(userDb, 'users', USER_ID)));
  });

  it('denies leftover self-service writes when Account lifecycle is disabled', async () => {
    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', USER_ID), {
        lifecycle: { status: 'disabled', disabledAt: '2026-08-31T00:00:00.000Z' },
      });
    });

    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const profileRef = doc(userDb, 'users', USER_ID);

    await assertFails(getDoc(profileRef));
    await assertFails(updateDoc(profileRef, { displayName: 'Disabled Name' }));
    await assertFails(updateDoc(profileRef, { phoneNumber: '+15550002222' }));
    await assertFails(updateDoc(profileRef, { avatarUrl: 'https://example.com/disabled.jpg' }));
    await assertFails(updateDoc(profileRef, { hideProgressTracking: true }));
    await assertFails(updateDoc(profileRef, { dismissedReviewIds: ['booking-review-disabled'] }));
    await assertFails(updateDoc(profileRef, { completedTodayTaskIds: ['task-disabled'] }));
    await assertFails(
      updateDoc(profileRef, {
        participantTodayChecklists: {
          'participant-disabled': { todaySkillItemIds: ['skill-x'] },
        },
      })
    );
    await assertFails(updateDoc(profileRef, { balanceUSD: 50 }));
    await assertFails(updateDoc(profileRef, { lifecycle: { status: 'active' } }));
    await assertFails(updateDoc(profileRef, { role: 'admin' }));
    await assertFails(updateDoc(profileRef, { systemRole: 'owner' }));
    await assertFails(updateDoc(profileRef, { instructorId: catalogId }));
    await assertFails(updateDoc(profileRef, { isInstructor: true }));
    await assertFails(
      setDoc(profileRef, {
        ...userProfile(USER_ID, 'user@example.com'),
        displayName: 'Replaced After Disable',
      })
    );
    await assertFails(
      updateDoc(doc(instructorDb, 'users', USER_ID), {
        level: 2,
        skillScores: { carving: 4 },
        skillComments: { carving: 'Target disable does not freeze evaluation' },
      })
    );
  });

  it('fails closed for malformed or unknown Account lifecycle on self-service writes', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const profileRef = doc(userDb, 'users', USER_ID);

    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', USER_ID), {
        lifecycle: { status: 'archived' },
      });
    });
    await assertFails(updateDoc(profileRef, { displayName: 'Unknown Lifecycle' }));

    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', USER_ID), { lifecycle: {} });
    });
    await assertFails(updateDoc(profileRef, { phoneNumber: '+15550003333' }));

    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', USER_ID), { lifecycle: 'disabled' });
    });
    await assertFails(updateDoc(profileRef, { balanceUSD: 50 }));
  });

  it('restores self-service after Admin SDK enable_account and does not freeze other-actor writes', async () => {
    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', USER_ID), {
        lifecycle: { status: 'disabled', disabledAt: '2026-08-31T00:00:00.000Z' },
      });
      await updateDoc(doc(context.firestore(), 'users', INSTRUCTOR_USER_ID), {
        lifecycle: { status: 'disabled', disabledAt: '2026-08-31T00:00:00.000Z' },
      });
    });

    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const reviewerDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();

    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { displayName: 'Still Disabled' }));

    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', USER_ID), {
        lifecycle: { status: 'active' },
        revision: 2,
      });
    });

    await assertSucceeds(
      updateDoc(doc(userDb, 'users', USER_ID), { displayName: 'Reenabled Name' })
    );
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { phoneNumber: '+15550004444' }));
    await assertFails(updateDoc(doc(userDb, 'users', USER_ID), { balanceUSD: 50 }));

    await assertFails(
      updateDoc(doc(instructorDb, 'users', USER_ID), {
        level: 3,
        skillScores: { carving: 5 },
        skillComments: { carving: 'Still evaluable' },
      })
    );
    await assertFails(
      updateDoc(doc(reviewerDb, 'instructors', catalogId), { rating: 4.2, reviewsCount: 3 })
    );
  });

  it('allows Admin SDK identity writes that canonical commands use', async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await updateDoc(doc(db, 'users', OTHER_USER_ID), {
        lifecycle: { status: 'disabled' },
        role: 'admin',
        instructorId: catalogId,
        isInstructor: true,
        revision: 2,
      });
      await updateDoc(doc(db, 'instructors', catalogId), {
        isAvailable: false,
        name: 'Server Catalog',
      });
      await updateDoc(doc(db, 'participants', participantId), {
        lifecycle: { status: 'archived' },
      });
      await updateDoc(doc(db, 'participant_management', managementId), { status: 'ended' });
      await updateDoc(doc(db, 'participant_blocks', blockId), { status: 'ended' });
      await setDoc(doc(db, 'instructors', 'instructor-server-created'), {
        instructorId: 'instructor-server-created',
        name: 'Server Created',
        isAvailable: true,
        revision: 1,
      });
    });

    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    await assertSucceeds(getDoc(doc(adminDb, 'users', OTHER_USER_ID)));
    await assertSucceeds(getDoc(doc(adminDb, 'instructors', catalogId)));
    // The document holds the private phone of the instructor.
    for (const reader of [
      testEnv.unauthenticatedContext(),
      testEnv.authenticatedContext(USER_ID),
      testEnv.authenticatedContext(INSTRUCTOR_USER_ID),
    ]) {
      await assertFails(getDoc(doc(reader.firestore(), 'instructors', catalogId)));
    }
    await assertSucceeds(getDoc(doc(adminDb, 'instructors', 'instructor-server-created')));
  });
});

describe('resort configuration and error logs', () => {
  it('checks the shared administrator revocation cutoff and TOTP claim on direct SDK access', async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', ADMIN_ID), {
        ...userProfile(ADMIN_ID, 'admin@example.com', 'admin'),
        adminSessionsRevokedThrough: 100,
        adminTotpRequired: true,
      });
      await setDoc(doc(db, 'error_logs', 'protected'), { id: 'protected' });
    });
    const read = (authTime: number, signInSecondFactor = 'phone') => {
      const firebase = { sign_in_provider: 'password', sign_in_second_factor: signInSecondFactor } as const;
      const db = testEnv.authenticatedContext(ADMIN_ID, { auth_time: authTime, firebase }).firestore();
      return getDoc(doc(db, 'error_logs', 'protected'));
    };
    await assertFails(read(100, 'totp'));
    await assertFails(read(101));
    await assertSucceeds(read(101, 'totp'));
  });

  it('restricts log reads to active administrators and blocks direct log deletion', async () => {
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'error_logs', 'legacy-log'), {
        id: 'wrong-id',
        userId: USER_ID,
      });
      await setDoc(
        doc(context.firestore(), 'users', ADMIN_ID),
        userProfile(ADMIN_ID, 'admin@example.com', 'admin')
      );
    });
    for (const uid of [null, USER_ID, OTHER_USER_ID]) {
      const db = (
        uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext()
      ).firestore();
      await assertFails(getDoc(doc(db, 'error_logs', 'legacy-log')));
      await assertFails(deleteDoc(doc(db, 'error_logs', 'legacy-log')));
    }
    const adminDb = testEnv.authenticatedContext(ADMIN_ID).firestore();
    await assertSucceeds(getDoc(doc(adminDb, 'error_logs', 'legacy-log')));
    await assertFails(updateDoc(doc(adminDb, 'error_logs', 'legacy-log'), { id: 'edited' }));
    await assertFails(setDoc(doc(adminDb, 'error_logs', 'new-log'), { id: 'new-log' }));
    await assertFails(deleteDoc(doc(adminDb, 'error_logs', 'legacy-log')));
    const ownerDb = testEnv.authenticatedContext(OWNER_ID).firestore();
    await assertFails(deleteDoc(doc(ownerDb, 'error_logs', 'already-missing')));
  });
  it('allows only admins to write resort configuration', async () => {
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const ownerDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();

    await assertFails(setDoc(doc(userDb, 'resort_data', 'config'), { nameEn: 'Unsafe update' }));
    await assertSucceeds(setDoc(doc(ownerDb, 'resort_data', 'config'), { nameEn: 'Chamonix' }));
  });

  it('rejects all direct client log writes, including bounded owner logs', async () => {
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const validLog = {
      userId: USER_ID,
      userEmail: 'user@example.com',
      message: 'Test error',
      stack: '',
    };

    await assertFails(setDoc(doc(anonymousDb, 'error_logs', 'anonymous-log'), validLog));
    await assertFails(setDoc(doc(userDb, 'error_logs', 'owned-log'), validLog));
    await assertFails(
      setDoc(doc(userDb, 'error_logs', 'spoofed-log'), {
        ...validLog,
        userEmail: 'other@example.com',
      })
    );
  });
});

describe('release identity and course access security', () => {
  it('revokes role authority for disabled Admin/Owner and Instructor Accounts', async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', ADMIN_ID), {
        ...userProfile(ADMIN_ID, 'admin@example.com', 'admin', 'owner'),
        lifecycle: { status: 'disabled' },
      });
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'coach@example.com'),
        instructorId: 'coach-own',
        lifecycle: { status: 'disabled' },
      });
      await setDoc(doc(db, 'courses', 'own-course'), { instructorRosterIds: ['coach-own'] });
      await setDoc(doc(db, 'course_chat_access', USER_ID, 'courses', 'own-course'), {
        activeCount: 1,
      });
    });
    const adminDb = testEnv.authenticatedContext(ADMIN_ID).firestore();
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();
    await assertFails(setDoc(doc(adminDb, 'settings', 'role-security-test'), { value: true }));
    await assertFails(
      getDoc(doc(instructorDb, 'course_chat_access', USER_ID, 'courses', 'own-course'))
    );
    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', ADMIN_ID), {
        lifecycle: { status: 'active' },
      });
      await updateDoc(doc(context.firestore(), 'users', INSTRUCTOR_USER_ID), {
        lifecycle: { status: 'active' },
      });
    });
    await assertSucceeds(setDoc(doc(adminDb, 'settings', 'role-security-test'), { value: true }));
    await assertSucceeds(
      getDoc(doc(instructorDb, 'course_chat_access', USER_ID, 'courses', 'own-course'))
    );
  });
  it.each([undefined, false])(
    'rejects unverified email ownership (%s) and own signup',
    async (verified) => {
      await seedData(async (context) => {
        const db = context.firestore();
        await setDoc(
          doc(db, 'users', 'client_email_victim'),
          userProfile('client_email_victim', 'victim@example.com')
        );
        await setDoc(doc(db, 'users', 'client_email_victim', 'wallet', 'state'), { amount: 100 });
        await setDoc(doc(db, 'participants', 'participant_victim'), { displayName: 'Victim' });
      });
      const db = testEnv
        .authenticatedContext('email-attacker', {
          email: 'victim@example.com',
          ...(verified === undefined ? {} : { email_verified: verified }),
        })
        .firestore();
      await assertFails(getDoc(doc(db, 'users', 'client_email_victim')));
      await assertFails(
        getDocs(query(collection(db, 'users'), where('email', '==', 'victim@example.com')))
      );
      await assertFails(
        updateDoc(doc(db, 'users', 'client_email_victim'), { displayName: 'Stolen' })
      );
      await assertFails(deleteDoc(doc(db, 'users', 'client_email_victim')));
      await assertFails(getDoc(doc(db, 'users', 'client_email_victim', 'wallet', 'state')));
      await assertFails(
        setDoc(doc(db, 'participant_management', 'forged'), {
          participantId: 'participant_victim',
          accountId: 'email-attacker',
        })
      );
      await assertFails(
        updateDoc(doc(db, 'participants', 'participant_victim'), {
          management: { accountId: 'email-attacker' },
        })
      );
      await assertFails(
        setDoc(doc(db, 'users', 'email-attacker'), {
          uid: 'email-attacker',
          email: 'victim@example.com',
          displayName: 'New signup',
          role: 'user',
          avatarUrl: '',
          dataScope: 'live',
        })
      );
      await assertFails(
        updateDoc(doc(db, 'users', 'email-attacker'), { email: 'changed@example.com' })
      );
      await assertFails(updateDoc(doc(db, 'users', 'email-attacker'), { systemRole: 'owner' }));
    }
  );

  it('requires a server claim even for a verified email and pins it to UID', async () => {
    await seedData(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users', 'verified-owner'),
        userProfile('verified-owner', 'victim@example.com')
      );
      await setDoc(
        doc(context.firestore(), 'users', 'client_email_victim'),
        userProfile('client_email_victim', 'victim@example.com')
      );
    });
    const db = testEnv
      .authenticatedContext('verified-owner', { email: 'victim@example.com', email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(db, 'users', 'client_email_victim')));
    await assertFails(
      getDocs(query(collection(db, 'users'), where('email', '==', 'victim@example.com')))
    );
    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', 'client_email_victim'), {
        claimedByAccountId: 'verified-owner',
      });
    });
    await assertSucceeds(getDoc(doc(db, 'users', 'client_email_victim')));
    const changedEmailDb = testEnv
      .authenticatedContext('another-uid', { email: 'victim@example.com', email_verified: true })
      .firestore();
    await assertFails(getDoc(doc(changedEmailDb, 'users', 'client_email_victim')));
    await assertFails(
      updateDoc(doc(db, 'users', 'client_email_victim'), { claimedByAccountId: 'another-uid' })
    );
    await assertFails(deleteDoc(doc(db, 'users', 'client_email_victim')));
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'bookings', 'legacy-claim-security'), {
        userId: 'client_email_victim',
        instructorId: 'legacy-coach',
        status: 'pending',
      });
    });
    await assertSucceeds(getDoc(doc(db, 'bookings', 'legacy-claim-security')));
    await seedData(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', 'client_email_victim'), {
        dataScope: 'test',
        testSessionId: 'session_other',
      });
    });
    await assertFails(getDoc(doc(db, 'bookings', 'legacy-claim-security')));
    await assertFails(
      updateDoc(doc(db, 'bookings', 'legacy-claim-security'), { userId: 'verified-owner' })
    );
    await assertFails(
      setDoc(doc(db, 'users', 'client_forged'), {
        ...userProfile('client_forged', 'victim@example.com'),
        dataScope: 'live',
      })
    );
  });

  it.each(['instructorRosterIds', 'instructorIds'])(
    'scopes instructor projection and message access to the course (%s)',
    async (rosterField) => {
      await seedData(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
        await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
          ...userProfile(INSTRUCTOR_USER_ID, 'coach@example.com'),
          instructorId: 'coach-own',
        });
        for (const [id, coach] of [
          ['own-course', 'coach-own'],
          ['other-course', 'coach-other'],
        ]) {
          await setDoc(doc(db, 'courses', id), { [rosterField]: [coach] });
          await setDoc(doc(db, 'course_chat_access', USER_ID, 'courses', id), {
            accountId: USER_ID,
            courseId: id,
            activeCount: 1,
          });
          await setDoc(doc(db, 'bookings', id, 'verified_chat_messages', 'message'), {
            senderId: USER_ID,
            text: 'Private',
          });
        }
      });
      const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();
      await assertSucceeds(
        getDoc(doc(instructorDb, 'course_chat_access', USER_ID, 'courses', 'own-course'))
      );
      await assertFails(
        getDoc(doc(instructorDb, 'course_chat_access', USER_ID, 'courses', 'other-course'))
      );
      await assertFails(
        getDoc(doc(instructorDb, 'bookings', 'other-course', 'verified_chat_messages', 'message'))
      );
      await assertSucceeds(
        getDoc(
          doc(
            testEnv.authenticatedContext(USER_ID).firestore(),
            'course_chat_access',
            USER_ID,
            'courses',
            'other-course'
          )
        )
      );
      await assertFails(
        getDoc(
          doc(
            testEnv.authenticatedContext(OTHER_USER_ID).firestore(),
            'course_chat_access',
            USER_ID,
            'courses',
            'own-course'
          )
        )
      );
      await assertFails(
        setDoc(
          doc(instructorDb, 'course_chat_access', INSTRUCTOR_USER_ID, 'courses', 'other-course'),
          { activeCount: 1 }
        )
      );
      const message = doc(
        testEnv.authenticatedContext(USER_ID).firestore(),
        'bookings',
        'own-course',
        'verified_chat_messages',
        'message'
      );
      await assertSucceeds(getDoc(message));
      await assertFails(updateDoc(message, { addedAuthority: 'forged' }));
      await assertFails(updateDoc(message, { isHomework: true }));
    }
  );
});

describe('notifications', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'notifications', 'notification-1'), {
        userId: USER_ID,
        title: 'Lesson update',
        message: 'Your lesson changed',
      });
    });
  });

  it('allows owners to delete their notifications and rejects other users', async () => {
    const otherDb = testEnv.authenticatedContext(OTHER_USER_ID).firestore();
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();

    await assertFails(deleteDoc(doc(otherDb, 'notifications', 'notification-1')));
    await assertSucceeds(deleteDoc(doc(ownerDb, 'notifications', 'notification-1')));
  });

  it('allows only a boolean isRead update, preserving recipient and server content', async () => {
    const db = testEnv.authenticatedContext(USER_ID).firestore();
    const ref = doc(db, 'notifications', 'notification-1');
    await assertSucceeds(updateDoc(ref, { isRead: true }));
    await assertSucceeds(updateDoc(ref, { isRead: false }));
    for (const patch of [
      { userId: OTHER_USER_ID },
      { title: 'Forged' },
      { message: 'Forged' },
      { dataScope: 'test' },
      { isRead: 'yes' },
      { isRead: true, userId: OTHER_USER_ID },
    ])
      await assertFails(updateDoc(ref, patch));
    await assertFails(
      updateDoc(
        doc(
          testEnv.authenticatedContext(OTHER_USER_ID).firestore(),
          'notifications',
          'notification-1'
        ),
        { isRead: true }
      )
    );
  });

  it('rejects client notification creation regardless of scope', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const notification = { userId: USER_ID, title: 'Lesson update', message: 'Changed' };
    await assertFails(
      setDoc(doc(ownerDb, 'notifications', 'notification-live'), {
        ...notification,
        dataScope: 'live',
      })
    );
    await assertFails(setDoc(doc(ownerDb, 'notifications', 'notification-unscoped'), notification));
    await assertFails(
      setDoc(doc(ownerDb, 'notifications', 'notification-session'), {
        ...notification,
        dataScope: 'live',
        testSessionId: 'test_session',
      })
    );
  });
});

describe('activity_logs', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', OTHER_USER_ID),
        userProfile(OTHER_USER_ID, 'other@example.com')
      );
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com'),
        instructorId: 'instructor-1',
      });
      await setDoc(doc(db, 'activity_logs', 'activity-1'), {
        userId: USER_ID,
        actorId: INSTRUCTOR_USER_ID,
        type: 'booking_completed',
        timestamp: '2026-07-28T12:00:00.000Z',
      });
    });
  });

  it('allows the student to read their activity logs and rejects other users', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const otherDb = testEnv.authenticatedContext(OTHER_USER_ID).firestore();

    await assertSucceeds(getDoc(doc(ownerDb, 'activity_logs', 'activity-1')));
    await assertFails(getDoc(doc(otherDb, 'activity_logs', 'activity-1')));
  });

  it('rejects stale-client and explicit LIVE activity log creates', async () => {
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();

    await assertFails(
      setDoc(doc(instructorDb, 'activity_logs', 'activity-2'), {
        userId: USER_ID,
        actorId: INSTRUCTOR_USER_ID,
        type: 'level_up',
        timestamp: '2026-07-28T12:00:00.000Z',
      })
    );
    await assertFails(
      setDoc(doc(instructorDb, 'activity_logs', 'activity-live'), {
        dataScope: 'live',
        userId: USER_ID,
        actorId: INSTRUCTOR_USER_ID,
        type: 'level_up',
        timestamp: '2026-07-28T12:00:00.000Z',
      })
    );
  });

  it('rejects client rewrites of server-owned level_up logs', async () => {
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();
    const logRef = doc(instructorDb, 'activity_logs', `act_level_${USER_ID}_2`);

    await assertFails(
      setDoc(logRef, {
        userId: USER_ID,
        actorId: INSTRUCTOR_USER_ID,
        type: 'level_up',
        timestamp: '2026-07-28T12:00:00.000Z',
        metadata: { oldLevel: 1, newLevel: 2 },
      })
    );

    await assertFails(
      setDoc(logRef, {
        userId: USER_ID,
        actorId: INSTRUCTOR_USER_ID,
        type: 'level_up',
        timestamp: '2026-07-28T12:05:00.000Z',
        metadata: { oldLevel: 1, newLevel: 2 },
      })
    );
  });

  it('rejects type changes and deletes on activity logs', async () => {
    const ownerDb = testEnv.authenticatedContext(USER_ID).firestore();
    const instructorDb = testEnv.authenticatedContext(INSTRUCTOR_USER_ID).firestore();

    await assertFails(
      updateDoc(doc(instructorDb, 'activity_logs', 'activity-1'), { type: 'review_created' })
    );
    await assertFails(deleteDoc(doc(ownerDb, 'activity_logs', 'activity-1')));
  });
});

describe('booking chat messages', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com'),
        instructorId: 'instructor-1',
      });
      await setDoc(doc(db, 'bookings', 'booking-chat-1'), {
        id: 'booking-chat-1',
        userId: USER_ID,
        instructorId: 'instructor-1',
        date: '2026-12-01',
        time: '09:00',
        durationHours: 1,
        totalPrice: 50,
        status: 'confirmed',
      });
      await setDoc(doc(db, 'settings', 'availability_slots_migration'), { complete: true });
    });
  });

  it('allows booking participants to read server-written messages and denies direct writes', async () => {
    const ownerDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const otherDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();
    const messageRef = doc(ownerDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-1');
    const message = {
      id: 'message-1',
      bookingId: 'booking-chat-1',
      senderId: USER_ID,
      senderName: USER_ID,
      senderAvatar: '',
      text: 'See you on the slope',
      timestamp: '2026-12-01T09:00:00.000Z',
    };

    await assertFails(setDoc(messageRef, message));
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-1'), message);
      await setDoc(doc(db, 'bookings', 'booking-chat-1', 'messages', 'archive-1'), message);
    });
    const archiveRef = doc(ownerDb, 'bookings', 'booking-chat-1', 'messages', 'archive-1');
    await assertFails(getDoc(archiveRef));
    await assertFails(updateDoc(archiveRef, { text: 'Changed outside callable' }));
    await assertSucceeds(
      getDoc(doc(instructorDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-1'))
    );
    await assertFails(getDoc(doc(otherDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-1')));
    await assertFails(
      setDoc(doc(otherDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-2'), {
        ...message,
        id: 'message-2',
        senderId: OTHER_USER_ID,
      })
    );
  });

  it('allows homework reads and denies direct homework writes', async () => {
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const studentDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const homework = {
      id: 'homework-1',
      bookingId: 'booking-chat-1',
      senderId: INSTRUCTOR_USER_ID,
      senderName: 'Coach',
      senderAvatar: '',
      text: 'Edge drills',
      timestamp: '2026-12-01T09:00:00.000Z',
      isHomework: true,
      homeworkForParticipantIds: ['participant_child_1'],
    };

    await assertFails(
      setDoc(doc(instructorDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'homework-1'), homework)
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'homework-1'), homework);
    });
    await assertFails(
      setDoc(doc(instructorDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'homework-legacy'), {
        ...homework,
        id: 'homework-legacy',
        homeworkForUserIds: [USER_ID],
      })
    );
    await assertFails(
      updateDoc(doc(instructorDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'homework-1'), {
        homeworkForUserIds: [USER_ID],
      })
    );
    await assertSucceeds(
      getDoc(doc(studentDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'homework-1'))
    );
  });

  it('denies client fabrication of course chat access and wallet ledger history', async () => {
    const studentDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    await assertFails(
      setDoc(doc(studentDb, 'course_chat_access', USER_ID, 'courses', 'course-group-1'), {
        accountId: USER_ID,
        courseId: 'course-group-1',
        activeCount: 1,
      })
    );
    await assertFails(
      setDoc(doc(studentDb, 'wallet_ledger', 'wl_forged_student'), {
        id: 'wl_forged_student',
        userId: USER_ID,
        amount: 5000,
        balanceAfter: 5000,
        type: 'starter_credit',
        createdAt: '2026-12-01T10:00:00.000Z',
      })
    );
  });

  it('allows course group participants to read server-written messages', async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'courses', 'course-group-1'), {
        title: 'Group Course',
        totalSeats: 10,
        availableSeats: 9,
        price: 100,
        instructorIds: ['instructor-1'],
      });
      await setDoc(doc(db, 'course_chat_access', USER_ID, 'courses', 'course-group-1'), {
        accountId: USER_ID,
        courseId: 'course-group-1',
        activeCount: 1,
      });
    });

    const studentDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const otherDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();

    const message = {
      id: 'course-message-1',
      bookingId: 'course-group-1',
      senderId: USER_ID,
      senderName: USER_ID,
      senderAvatar: '',
      text: 'Question about the course',
      timestamp: '2026-12-01T09:00:00.000Z',
    };

    await assertFails(
      setDoc(doc(studentDb, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-1'), message)
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-1'), message);
    });
    await assertSucceeds(
      getDoc(doc(instructorDb, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-1'))
    );
    await assertFails(
      setDoc(doc(instructorDb, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-2'), {
        ...message,
        id: 'course-message-2',
        senderId: INSTRUCTOR_USER_ID,
        text: 'Welcome to the course',
      })
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-2'), {
        ...message,
        id: 'course-message-2',
        senderId: INSTRUCTOR_USER_ID,
        text: 'Welcome to the course',
      });
    });
    await assertSucceeds(
      getDoc(doc(studentDb, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-2'))
    );
    await assertFails(
      getDoc(doc(otherDb, 'bookings', 'course-group-1', 'verified_chat_messages', 'course-message-1'))
    );
  });

  it('shares course chat between all enrolled students and assigned instructors', async () => {
    const courseId = 'course-group-all';
    const studentOneBookingId = `booking_course_${USER_ID}_${courseId}`;
    const studentTwoBookingId = `booking_course_${OTHER_USER_ID}_${courseId}`;

    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users', OTHER_USER_ID),
        userProfile(OTHER_USER_ID, 'other@example.com')
      );
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID_2), {
        ...userProfile(INSTRUCTOR_USER_ID_2, 'instructor2@example.com'),
        instructorId: 'instructor-2',
      });
      await setDoc(doc(db, 'courses', courseId), {
        title: 'Shared Group Course',
        totalSeats: 10,
        availableSeats: 8,
        price: 100,
        instructorIds: ['instructor-1', 'instructor-2'],
      });
      await setDoc(doc(db, 'bookings', studentOneBookingId), {
        id: studentOneBookingId,
        userId: USER_ID,
        courseId,
        instructorId: `course_${courseId}`,
        date: '2026-12-01',
        time: '09:00',
        durationHours: 4,
        totalPrice: 100,
        status: 'confirmed',
      });
      await setDoc(doc(db, 'bookings', studentTwoBookingId), {
        id: studentTwoBookingId,
        userId: OTHER_USER_ID,
        courseId,
        instructorId: `course_${courseId}`,
        date: '2026-12-01',
        time: '09:00',
        durationHours: 4,
        totalPrice: 100,
        status: 'confirmed',
      });
      await setDoc(doc(db, 'course_chat_access', USER_ID, 'courses', courseId), {
        accountId: USER_ID,
        courseId,
        activeCount: 1,
      });
      await setDoc(doc(db, 'course_chat_access', OTHER_USER_ID, 'courses', courseId), {
        accountId: OTHER_USER_ID,
        courseId,
        activeCount: 1,
      });
    });

    const studentOneDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const studentTwoDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();
    const instructorOneDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const instructorTwoDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID_2, { email: 'instructor2@example.com' })
      .firestore();

    const sharedMessage = {
      id: 'shared-message-1',
      bookingId: courseId,
      senderId: USER_ID,
      senderName: USER_ID,
      senderAvatar: '',
      text: 'Hello everyone',
      timestamp: '2026-12-01T09:00:00.000Z',
    };

    await assertFails(
      setDoc(doc(studentOneDb, 'bookings', courseId, 'verified_chat_messages', 'shared-message-1'), sharedMessage)
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', courseId, 'verified_chat_messages', 'shared-message-1'), sharedMessage);
    });
    await assertSucceeds(
      getDoc(doc(studentTwoDb, 'bookings', courseId, 'verified_chat_messages', 'shared-message-1'))
    );
    await assertSucceeds(
      getDoc(doc(instructorOneDb, 'bookings', courseId, 'verified_chat_messages', 'shared-message-1'))
    );
    await assertFails(
      setDoc(doc(instructorTwoDb, 'bookings', courseId, 'verified_chat_messages', 'shared-message-2'), {
        ...sharedMessage,
        id: 'shared-message-2',
        senderId: INSTRUCTOR_USER_ID_2,
        text: 'Reply from second instructor',
      })
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', courseId, 'verified_chat_messages', 'shared-message-2'), {
        ...sharedMessage,
        id: 'shared-message-2',
        senderId: INSTRUCTOR_USER_ID_2,
        text: 'Reply from second instructor',
      });
    });
    await assertSucceeds(
      getDoc(doc(studentOneDb, 'bookings', courseId, 'verified_chat_messages', 'shared-message-2'))
    );

    const legacyMessage = {
      id: 'legacy-message-1',
      bookingId: studentOneBookingId,
      senderId: USER_ID,
      senderName: USER_ID,
      senderAvatar: '',
      text: 'Legacy path message',
      timestamp: '2026-12-01T09:05:00.000Z',
    };

    await assertFails(
      setDoc(
        doc(studentOneDb, 'bookings', studentOneBookingId, 'verified_chat_messages', 'legacy-message-1'),
        legacyMessage
      )
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'bookings', studentOneBookingId, 'verified_chat_messages', 'legacy-message-1'),
        legacyMessage
      );
    });
    await assertSucceeds(
      getDoc(doc(instructorOneDb, 'bookings', studentOneBookingId, 'verified_chat_messages', 'legacy-message-1'))
    );
    await assertSucceeds(
      getDoc(doc(instructorTwoDb, 'bookings', studentOneBookingId, 'verified_chat_messages', 'legacy-message-1'))
    );
  });

  it('denies direct message edits and deletes, including Admin', async () => {
    const ownerDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const messageRef = doc(ownerDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-admin');

    await assertFails(
      setDoc(messageRef, {
        id: 'message-admin',
        bookingId: 'booking-chat-1',
        senderId: USER_ID,
        senderName: USER_ID,
        senderAvatar: '',
        text: 'Original text',
        timestamp: '2026-12-01T09:00:00.000Z',
      })
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-admin'), {
        id: 'message-admin',
        bookingId: 'booking-chat-1',
        senderId: USER_ID,
        senderName: USER_ID,
        senderAvatar: '',
        text: 'Original text',
        timestamp: '2026-12-01T09:00:00.000Z',
      });
    });

    await assertFails(updateDoc(messageRef, { text: 'Edited by participant' }));
    await assertFails(
      updateDoc(doc(adminDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-admin'), {
        text: 'Edited by admin',
      })
    );
    await assertFails(
      deleteDoc(doc(adminDb, 'bookings', 'booking-chat-1', 'verified_chat_messages', 'message-admin'))
    );
  });
});

const CANONICAL_CHAT_CUSTOMER_ID = 'account_canonical_chat_customer';
const CANONICAL_CHAT_PARTICIPANT_ID = 'participant_canonical_chat_01';
const CANONICAL_CHAT_MANAGEMENT_ID = 'management_canonical_chat_01';
const CANONICAL_CHAT_BOOKING_ID = 'booking_canonical_chat_01';
const CANONICAL_CHAT_INSTRUCTOR_ID = 'instructor_canonical_chat_01';
const CANONICAL_CHAT_INSTRUCTOR_USER_ID = 'user_instructor_canonical_chat';

const canonicalChatTimestamp = {
  seconds: 1_735_689_600,
  nanoseconds: 0,
};

function canonicalChatAudit() {
  return {
    createdByCommandId: 'command_canonical_chat_fixture',
    lastChangedByCommandId: 'command_canonical_chat_fixture',
    correlationId: 'correlation_canonical_chat_fixture',
  };
}

function canonicalChatBookingFixture(bookingId = CANONICAL_CHAT_BOOKING_ID) {
  return {
    bookingId,
    attribution: {
      bookingOrigin: 'account',
      bookedBy: { kind: 'account', accountId: CANONICAL_CHAT_CUSTOMER_ID },
    },
    party: {
      kind: 'individual',
      participantIds: [CANONICAL_CHAT_PARTICIPANT_ID],
    },
    occurrence: {
      occurrenceId: 'occurrence_canonical_chat_fixture',
      instructorId: CANONICAL_CHAT_INSTRUCTOR_ID,
      interval: {
        startsAt: canonicalChatTimestamp,
        endsAt: { seconds: 1_735_693_200, nanoseconds: 0 },
      },
      timeZone: 'Asia/Almaty',
      scheduleRevision: 1,
      serviceParty: {
        participantIds: [CANONICAL_CHAT_PARTICIPANT_ID],
        frozenAt: canonicalChatTimestamp,
      },
    },
    lifecycle: { status: 'confirmed' },
    paymentId: 'payment_canonical_chat_fixture',
    payerAccountId: CANONICAL_CHAT_CUSTOMER_ID,
    revision: 1,
    createdAt: canonicalChatTimestamp,
    updatedAt: canonicalChatTimestamp,
    audit: canonicalChatAudit(),
  };
}

async function seedCanonicalChatFixture() {
  await seedData(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', CANONICAL_CHAT_CUSTOMER_ID), {
      accountId: CANONICAL_CHAT_CUSTOMER_ID,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: canonicalChatTimestamp,
      updatedAt: canonicalChatTimestamp,
      audit: canonicalChatAudit(),
      email: 'customer-canonical-chat@example.com',
      displayName: 'Canonical Chat Customer',
      role: 'user',
    });
    await setDoc(doc(db, 'users', CANONICAL_CHAT_INSTRUCTOR_USER_ID), {
      ...userProfile(CANONICAL_CHAT_INSTRUCTOR_USER_ID, 'instructor-canonical-chat@example.com'),
      instructorId: CANONICAL_CHAT_INSTRUCTOR_ID,
    });
    await setDoc(doc(db, 'instructors', CANONICAL_CHAT_INSTRUCTOR_ID), {
      id: CANONICAL_CHAT_INSTRUCTOR_ID,
      name: 'Canonical Chat Instructor',
      pricePerHourKZT: 12_000,
      isAvailable: true,
    });
    await setDoc(doc(db, 'participants', CANONICAL_CHAT_PARTICIPANT_ID), {
      participantId: CANONICAL_CHAT_PARTICIPANT_ID,
      displayName: 'Canonical Chat Participant',
      age: { kind: 'age_years', years: 30 },
      skillLevel: 'intermediate',
      discipline: 'ski',
      management: {
        kind: 'managed',
        participantManagementId: CANONICAL_CHAT_MANAGEMENT_ID,
      },
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: canonicalChatTimestamp,
      updatedAt: canonicalChatTimestamp,
      audit: canonicalChatAudit(),
    });
    await setDoc(doc(db, 'participant_management', CANONICAL_CHAT_MANAGEMENT_ID), {
      participantManagementId: CANONICAL_CHAT_MANAGEMENT_ID,
      participantId: CANONICAL_CHAT_PARTICIPANT_ID,
      accountId: CANONICAL_CHAT_CUSTOMER_ID,
      role: 'owner',
      authority: 'self',
      status: 'active',
      revision: 1,
      createdAt: canonicalChatTimestamp,
      updatedAt: canonicalChatTimestamp,
      audit: canonicalChatAudit(),
    });
    await setDoc(doc(db, 'participant_management_active_owner', CANONICAL_CHAT_PARTICIPANT_ID), {
      participantId: CANONICAL_CHAT_PARTICIPANT_ID,
      accountId: CANONICAL_CHAT_CUSTOMER_ID,
      participantManagementId: CANONICAL_CHAT_MANAGEMENT_ID,
      managementRevision: 1,
      updatedAt: canonicalChatTimestamp,
      lastChangedByCommandId: 'command_canonical_chat_fixture',
      correlationId: 'correlation_canonical_chat_fixture',
    });
    await setDoc(doc(db, 'bookings', CANONICAL_CHAT_BOOKING_ID), canonicalChatBookingFixture());
  });
}

describe('canonical booking chat messages', () => {
  beforeEach(async () => {
    await seedCanonicalChatFixture();
  });

  it('allows managing customer accounts to list and read canonical booking messages', async () => {
    const customerDb = testEnv
      .authenticatedContext(CANONICAL_CHAT_CUSTOMER_ID, {
        email: 'customer-canonical-chat@example.com',
      })
      .firestore();
    const message = {
      id: 'canonical-message-1',
      bookingId: CANONICAL_CHAT_BOOKING_ID,
      senderId: CANONICAL_CHAT_CUSTOMER_ID,
      senderName: CANONICAL_CHAT_CUSTOMER_ID,
      senderAvatar: '',
      text: 'Canonical booking chat works',
      timestamp: '2026-12-01T09:00:00.000Z',
    };

    await assertFails(
      setDoc(
        doc(customerDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-1'),
        message
      )
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-1'),
        message
      );
    });
    await assertSucceeds(
      getDocs(collection(customerDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages'))
    );
    await assertSucceeds(
      getDoc(
        doc(customerDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-1')
      )
    );
  });

  it('denies unrelated students from canonical booking chat', async () => {
    const otherDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();

    await assertFails(
      getDocs(collection(otherDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages'))
    );
    await assertFails(
      getDoc(doc(otherDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-1'))
    );
    await assertFails(
      setDoc(
        doc(otherDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-2'),
        {
          id: 'canonical-message-2',
          bookingId: CANONICAL_CHAT_BOOKING_ID,
          senderId: OTHER_USER_ID,
          senderName: OTHER_USER_ID,
          senderAvatar: '',
          text: 'Should not send',
          timestamp: '2026-12-01T09:05:00.000Z',
        }
      )
    );
  });

  it('allows assigned canonical instructors and denies unrelated instructors', async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-1'),
        {
          id: 'canonical-message-1',
          bookingId: CANONICAL_CHAT_BOOKING_ID,
          senderId: CANONICAL_CHAT_CUSTOMER_ID,
          senderName: CANONICAL_CHAT_CUSTOMER_ID,
          senderAvatar: '',
          text: 'Canonical booking chat works',
          timestamp: '2026-12-01T09:00:00.000Z',
        }
      );
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com'),
        instructorId: 'instructor-1',
      });
    });

    const instructorDb = testEnv
      .authenticatedContext(CANONICAL_CHAT_INSTRUCTOR_USER_ID, {
        email: 'instructor-canonical-chat@example.com',
      })
      .firestore();
    const unrelatedInstructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();

    await assertSucceeds(
      getDoc(
        doc(instructorDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-1')
      )
    );
    await assertFails(
      setDoc(
        doc(
          instructorDb,
          'bookings',
          CANONICAL_CHAT_BOOKING_ID,
          'verified_chat_messages',
          'canonical-message-instructor'
        ),
        {
          id: 'canonical-message-instructor',
          bookingId: CANONICAL_CHAT_BOOKING_ID,
          senderId: CANONICAL_CHAT_INSTRUCTOR_USER_ID,
          senderName: CANONICAL_CHAT_INSTRUCTOR_USER_ID,
          senderAvatar: '',
          text: 'Instructor reply',
          timestamp: '2026-12-01T09:10:00.000Z',
        }
      )
    );
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db,
          'bookings',
          CANONICAL_CHAT_BOOKING_ID,
          'verified_chat_messages',
          'canonical-message-instructor'
        ),
        {
          id: 'canonical-message-instructor',
          bookingId: CANONICAL_CHAT_BOOKING_ID,
          senderId: CANONICAL_CHAT_INSTRUCTOR_USER_ID,
          senderName: CANONICAL_CHAT_INSTRUCTOR_USER_ID,
          senderAvatar: '',
          text: 'Instructor reply',
          timestamp: '2026-12-01T09:10:00.000Z',
        }
      );
    });
    await assertFails(
      getDoc(
        doc(
          unrelatedInstructorDb,
          'bookings',
          CANONICAL_CHAT_BOOKING_ID,
          'verified_chat_messages',
          'canonical-message-1'
        )
      )
    );
  });

  it('preserves Admin reads while containing canonical chat deletion', async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-admin'),
        {
          id: 'canonical-message-admin',
          bookingId: CANONICAL_CHAT_BOOKING_ID,
          senderId: CANONICAL_CHAT_CUSTOMER_ID,
          senderName: CANONICAL_CHAT_CUSTOMER_ID,
          senderAvatar: '',
          text: 'Admin-managed message',
          timestamp: '2026-12-01T09:15:00.000Z',
        }
      );
    });

    const adminDb = testEnv.authenticatedContext(OWNER_ID).firestore();

    await assertSucceeds(
      getDoc(
        doc(adminDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-admin')
      )
    );
    await assertFails(
      deleteDoc(
        doc(adminDb, 'bookings', CANONICAL_CHAT_BOOKING_ID, 'verified_chat_messages', 'canonical-message-admin')
      )
    );
  });
});

// Mirrors production canonical lesson bookings (minimal occurrence, no legacy userId).
const PROD_SHAPED_ACCOUNT_ID = 'F5mwFT8KvAOkYHxlElpagT1yftr1';
const PROD_SHAPED_SELF_PARTICIPANT_ID =
  '29ea271f35c01d51545cd77e56c3d2fc5990712f40f49279d98a83eb127c67b2';
const PROD_SHAPED_DEPENDENT_PARTICIPANT_ID =
  '2df3b3f88bad9e47232a77a29813a5eb220bc2917f6495db87d3edc0d0323bd7';
const PROD_SHAPED_SELF_BOOKING_ID = 'booking_b30f2dfe00f04cdb85d5092902bf99d4';
const PROD_SHAPED_DEPENDENT_BOOKING_ID = 'booking_633eed84516f4459a8baba8a20af0667';
const PROD_SHAPED_INSTRUCTOR_ID = 'ins_elena';

function productionShapedCanonicalBooking(
  bookingId: string,
  participantId: string
): Record<string, unknown> {
  return {
    bookingId,
    payerAccountId: PROD_SHAPED_ACCOUNT_ID,
    attribution: {
      bookingOrigin: 'account',
      bookedBy: { kind: 'account', accountId: PROD_SHAPED_ACCOUNT_ID },
    },
    party: {
      kind: 'individual',
      participantIds: [participantId],
    },
    occurrence: {
      instructorId: PROD_SHAPED_INSTRUCTOR_ID,
    },
    lifecycle: { status: 'confirmed' },
  };
}

async function seedProductionShapedCanonicalChatFixture() {
  await seedData(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', PROD_SHAPED_ACCOUNT_ID), {
      ...userProfile(PROD_SHAPED_ACCOUNT_ID, 'ksusha@test.ru'),
      accountId: PROD_SHAPED_ACCOUNT_ID,
    });
    await setDoc(doc(db, 'participant_management_active_owner', PROD_SHAPED_SELF_PARTICIPANT_ID), {
      participantId: PROD_SHAPED_SELF_PARTICIPANT_ID,
      accountId: PROD_SHAPED_ACCOUNT_ID,
      participantManagementId: 'management_prod_shaped_self',
      managementRevision: 1,
      updatedAt: canonicalChatTimestamp,
      lastChangedByCommandId: 'command_prod_shaped_fixture',
      correlationId: 'correlation_prod_shaped_fixture',
    });
    await setDoc(
      doc(db, 'participant_management_active_owner', PROD_SHAPED_DEPENDENT_PARTICIPANT_ID),
      {
        participantId: PROD_SHAPED_DEPENDENT_PARTICIPANT_ID,
        accountId: PROD_SHAPED_ACCOUNT_ID,
        participantManagementId: 'management_prod_shaped_dependent',
        managementRevision: 1,
        updatedAt: canonicalChatTimestamp,
        lastChangedByCommandId: 'command_prod_shaped_fixture',
        correlationId: 'correlation_prod_shaped_fixture',
      }
    );
    await setDoc(
      doc(db, 'bookings', PROD_SHAPED_SELF_BOOKING_ID),
      productionShapedCanonicalBooking(PROD_SHAPED_SELF_BOOKING_ID, PROD_SHAPED_SELF_PARTICIPANT_ID)
    );
    await setDoc(
      doc(db, 'bookings', PROD_SHAPED_DEPENDENT_BOOKING_ID),
      productionShapedCanonicalBooking(
        PROD_SHAPED_DEPENDENT_BOOKING_ID,
        PROD_SHAPED_DEPENDENT_PARTICIPANT_ID
      )
    );
  });
}

describe('production-shaped canonical booking chat messages', () => {
  beforeEach(async () => {
    await seedProductionShapedCanonicalChatFixture();
  });

  it('allows ksusha account to list and read messages on both production-shaped bookings', async () => {
    const customerDb = testEnv
      .authenticatedContext(PROD_SHAPED_ACCOUNT_ID, { email: 'ksusha@test.ru' })
      .firestore();

    for (const bookingId of [PROD_SHAPED_SELF_BOOKING_ID, PROD_SHAPED_DEPENDENT_BOOKING_ID]) {
      await assertSucceeds(getDocs(collection(customerDb, 'bookings', bookingId, 'verified_chat_messages')));
      const message = {
        id: `message-${bookingId}`,
        bookingId,
        senderId: PROD_SHAPED_ACCOUNT_ID,
        senderName: PROD_SHAPED_ACCOUNT_ID,
        senderAvatar: '',
        text: 'Production-shaped canonical chat',
        timestamp: '2026-12-01T09:00:00.000Z',
      };
      await assertFails(
        setDoc(doc(customerDb, 'bookings', bookingId, 'verified_chat_messages', message.id), message)
      );
      await seedData(async (context) => {
        await setDoc(doc(context.firestore(), 'bookings', bookingId, 'verified_chat_messages', message.id), message);
      });
      await assertSucceeds(
        getDoc(doc(customerDb, 'bookings', bookingId, 'verified_chat_messages', `message-${bookingId}`))
      );
    }
  });

  it('denies unrelated accounts on production-shaped canonical bookings', async () => {
    const otherDb = testEnv
      .authenticatedContext(OTHER_USER_ID, { email: 'other@example.com' })
      .firestore();

    for (const bookingId of [PROD_SHAPED_SELF_BOOKING_ID, PROD_SHAPED_DEPENDENT_BOOKING_ID]) {
      await assertFails(getDocs(collection(otherDb, 'bookings', bookingId, 'verified_chat_messages')));
    }
  });

  it('denies direct client reads of participant_management_active_owner while rule get() still authorizes chat', async () => {
    const customerDb = testEnv
      .authenticatedContext(PROD_SHAPED_ACCOUNT_ID, { email: 'ksusha@test.ru' })
      .firestore();

    await assertFails(
      getDoc(
        doc(customerDb, 'participant_management_active_owner', PROD_SHAPED_SELF_PARTICIPANT_ID)
      )
    );
    await assertFails(
      getDoc(
        doc(customerDb, 'participant_management_active_owner', PROD_SHAPED_DEPENDENT_PARTICIPANT_ID)
      )
    );
    await assertFails(getDocs(collection(customerDb, 'participant_management_active_owner')));

    await assertSucceeds(
      getDocs(collection(customerDb, 'bookings', PROD_SHAPED_SELF_BOOKING_ID, 'verified_chat_messages'))
    );
    await assertSucceeds(
      getDocs(collection(customerDb, 'bookings', PROD_SHAPED_DEPENDENT_BOOKING_ID, 'verified_chat_messages'))
    );
  });
});

describe('course enrollment transactions', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'courses', 'course-1'), {
        title: 'Course',
        totalSeats: 2,
        availableSeats: 2,
        price: 100,
      });
    });
  });

  it('rejects standalone seat changes and client enrollment transactions', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const courseRef = doc(db, 'courses', 'course-1');
    const bookingRef = doc(db, 'bookings', `booking_course_${USER_ID}_course-1`);
    const userRef = doc(db, 'users', USER_ID);

    await seedData(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users', USER_ID),
        userProfile(USER_ID, 'user@example.com', 'user')
      );
    });

    await assertFails(updateDoc(courseRef, { availableSeats: 1 }));

    await assertFails(
      runTransaction(db, async (transaction) => {
        const courseSnapshot = await transaction.get(courseRef);
        expect(courseSnapshot.exists()).toBe(true);

        transaction.update(userRef, { balanceUSD: 0 });
        transaction.update(courseRef, { availableSeats: 1 });
        transaction.set(bookingRef, {
          id: bookingRef.id,
          userId: USER_ID,
          courseId: 'course-1',
          instructorId: 'course_course-1',
          instructorName: 'Course',
          instructorAvatar: '',
          date: '2026-12-01',
          time: '09:00',
          durationHours: 2,
          totalPrice: 100,
          status: 'confirmed',
          difficulty: 'intermediate',
          notes: '',
        });
      })
    );
  });

  it('rejects re-enrollment by replacing a cancelled course booking', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const courseRef = doc(db, 'courses', 'course-1');
    const bookingRef = doc(db, 'bookings', `booking_course_${USER_ID}_course-1`);
    const userRef = doc(db, 'users', USER_ID);

    await seedData(async (context) => {
      const seedDb = context.firestore();
      await setDoc(doc(seedDb, 'users', USER_ID), userProfile(USER_ID, 'user@example.com', 'user'));
      await setDoc(
        doc(seedDb, 'bookings', bookingRef.id),
        buildCourseEnrollmentBooking(USER_ID, 'course-1', {
          instructorName: 'Course',
          instructorAvatar: '',
          date: '2026-12-01',
          time: '09:00',
          durationHours: 2,
          totalPrice: 100,
          notes: '',
          status: 'cancelled',
        })
      );
      await setDoc(doc(seedDb, 'availability_slots', bookingRef.id), {
        bookingId: bookingRef.id,
        instructorId: 'course_course-1',
        date: '2026-12-01',
        time: '09:00',
        durationHours: 2,
        slotType: 'lesson',
      });
    });

    await assertFails(
      runTransaction(db, async (transaction) => {
        transaction.update(userRef, { balanceUSD: 0 });
        transaction.set(
          bookingRef,
          buildCourseEnrollmentBooking(USER_ID, 'course-1', {
            instructorName: 'Course',
            instructorAvatar: '',
            date: '2026-12-01',
            time: '09:00',
            durationHours: 2,
            totalPrice: 100,
            notes: '',
            status: 'confirmed',
          })
        );
        transaction.update(courseRef, { availableSeats: 1 });
      })
    );
  });

  it('rejects the production enrollment transaction because enrollment belongs to Callables', async () => {
    const db = testEnv
      .authenticatedContext(PROD_USER_ID, { email: 'user@example.com' })
      .firestore();
    const courseRef = doc(db, 'courses', PROD_COURSE_ID);
    const bookingRef = doc(db, 'bookings', prodBookingId(PROD_USER_ID, PROD_COURSE_ID));
    const userRef = doc(db, 'users', PROD_USER_ID);

    await seedData(async (context) => {
      const seedDb = context.firestore();
      await setDoc(doc(seedDb, 'users', PROD_USER_ID), {
        ...userProfile(PROD_USER_ID, 'user@example.com', 'user'),
        balanceUSD: 3860,
      });
      await setDoc(doc(seedDb, 'courses', PROD_COURSE_ID), buildProdCourseSeed(PROD_COURSE_ID, 3));
      await setDoc(
        doc(seedDb, 'bookings', bookingRef.id),
        buildCourseEnrollmentBooking(PROD_USER_ID, PROD_COURSE_ID, { status: 'cancelled' })
      );
      await setDoc(doc(seedDb, 'availability_slots', bookingRef.id), {
        bookingId: bookingRef.id,
        instructorId: `course_${PROD_COURSE_ID}`,
        date: '2026-12-02',
        time: '09:00',
        durationHours: 20,
        slotType: 'lesson',
      });
    });

    await assertFails(
      runTransaction(db, async (transaction) => {
        transaction.update(userRef, { balanceUSD: 3661 });
        transaction.set(bookingRef, buildCourseEnrollmentBooking(PROD_USER_ID, PROD_COURSE_ID));
        transaction.update(courseRef, { availableSeats: 2 });
      })
    );
  });

  it('rejects seat decrement without the enrollInCourse Callable', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const courseRef = doc(db, 'courses', 'course-no-total-seats');
    const bookingRef = doc(db, 'bookings', `booking_course_${USER_ID}_course-no-total-seats`);

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'courses', 'course-no-total-seats'), {
        title: 'Legacy Course',
        availableSeats: 2,
        price: 100,
      });
    });

    await assertFails(
      runTransaction(db, async (transaction) => {
        transaction.update(courseRef, { availableSeats: 1 });
        transaction.set(bookingRef, {
          id: bookingRef.id,
          userId: USER_ID,
          courseId: 'course-no-total-seats',
          instructorId: 'course_course-no-total-seats',
          instructorName: 'Legacy Course',
          instructorAvatar: '',
          date: '2026-12-01',
          time: '09:00',
          durationHours: 2,
          totalPrice: 100,
          status: 'confirmed',
          difficulty: 'intermediate',
          notes: '',
        });
      })
    );
  });

  it('denies leftover profile money field writes during course payment', async () => {
    const db = testEnv
      .authenticatedContext(PROD_USER_ID, { email: 'user@example.com' })
      .firestore();
    const userRef = doc(db, 'users', PROD_USER_ID);

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'users', PROD_USER_ID), {
        ...userProfile(PROD_USER_ID, 'user@example.com', 'user'),
        balanceUSD: 3860,
      });
    });

    await assertFails(updateDoc(userRef, { balanceUSD: 3661 }));
  });

  it('blocks balance writes when balanceUSD was never set on the profile', async () => {
    const db = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const userRef = doc(db, 'users', USER_ID);

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'users', USER_ID), {
        uid: USER_ID,
        email: 'user@example.com',
        displayName: USER_ID,
        role: 'user',
        avatarUrl: '',
      });
    });

    await assertFails(updateDoc(userRef, { balanceUSD: 50 }));
  });

  it('rejects direct admin cancellation because cancellation belongs to the Callable transaction', async () => {
    const adminDb = testEnv.authenticatedContext(OWNER_ID).firestore();
    const courseRef = doc(adminDb, 'courses', 'course-1');
    const bookingRef = doc(adminDb, 'bookings', `booking_course_${USER_ID}_course-1`);
    const userRef = doc(adminDb, 'users', USER_ID);

    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com', 'user'));
      await setDoc(doc(db, 'bookings', bookingRef.id), {
        id: bookingRef.id,
        userId: USER_ID,
        courseId: 'course-1',
        instructorId: 'course_course-1',
        instructorName: 'Course',
        instructorAvatar: '',
        date: '2026-12-01',
        time: '09:00',
        durationHours: 2,
        totalPrice: 100,
        status: 'confirmed',
        difficulty: 'intermediate',
        notes: '',
      });
      await setDoc(doc(db, 'courses', 'course-1'), {
        title: 'Course',
        totalSeats: 2,
        availableSeats: 1,
        price: 100,
      });
    });

    await assertFails(
      runTransaction(adminDb, async (transaction) => {
        transaction.update(bookingRef, { status: 'cancelled' });
        transaction.update(userRef, { balanceUSD: 200 });
        transaction.update(courseRef, { availableSeats: 2 });
      })
    );
  });
});

describe('canonical Course write protection', () => {
  const CANONICAL_COURSE_ID = 'course-canonical-provisioned';
  const OPERATED_COURSE_ID = 'course-canonical-operated';
  const TEST_COURSE_ID = 'course-canonical-test';
  const LEGACY_COURSE_ID = 'course-legacy';
  const canonicalCourseData = (
    courseId: string,
    phase: 'provisioned' | 'operated' | 'test' = 'operated'
  ) =>
    CourseSchema.parse({
      courseId,
      ...(phase === 'test'
        ? { dataScope: 'test', testSessionId: 'test_session', sourceCourseId: OPERATED_COURSE_ID }
        : { dataScope: 'live' }),
      lifecycle: phase === 'operated' ? 'archived' : 'active',
      title: 'Canonical Course',
      price: 100_000,
      capacity: { totalSeats: 8, availableSeats: 8 },
      instructorRosterIds: ['instructor-1'],
      startAt: { seconds: 1_700_000_000, nanoseconds: 0 },
      scheduleProjection: {
        courseDayCount: 1,
        finalCourseDayEndsAt: { seconds: 1_700_010_000, nanoseconds: 0 },
        courseScheduleRevision: 1,
      },
      revision: phase === 'operated' ? 3 : 1,
      createdAt: { seconds: 1_700_000_000, nanoseconds: 0 },
      updatedAt: { seconds: 1_700_000_000, nanoseconds: 0 },
      audit: {
        createdByCommandId: 'command_seed',
        lastChangedByCommandId: phase === 'operated' ? 'command_archive' : 'command_seed',
        correlationId: 'correlation_seed',
      },
      ...(phase === 'provisioned'
        ? {
            provisioningManifestFingerprint: 'a'.repeat(64),
            provisioningExpectedCourseDayIds: ['course-day-1'],
          }
        : {}),
    });

  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', ADMIN_ID), userProfile(ADMIN_ID, 'admin@example.com', 'admin'));
      await setDoc(
        doc(db, 'courses', CANONICAL_COURSE_ID),
        canonicalCourseData(CANONICAL_COURSE_ID, 'provisioned')
      );
      await setDoc(doc(db, 'courses', OPERATED_COURSE_ID), canonicalCourseData(OPERATED_COURSE_ID));
      await setDoc(doc(db, 'courses', TEST_COURSE_ID), canonicalCourseData(TEST_COURSE_ID, 'test'));
      await setDoc(doc(db, 'courses', LEGACY_COURSE_ID), {
        title: 'Legacy Marker Course',
        totalSeats: 8,
        availableSeats: 8,
        price: 100,
        duration: '5 days',
        description: 'Legacy',
        dates: 'December',
        bgImageUrl: 'https://example.com/legacy.jpg',
        instructorIds: ['instructor-1'],
      });
    });
  });

  it('denies admin client update when canonical provisioning marker is present', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    await assertFails(
      updateDoc(doc(adminDb, 'courses', CANONICAL_COURSE_ID), {
        instructorIds: ['instructor-1'],
        description: 'Legacy contamination attempt',
      })
    );
  });

  it('allows LIVE reads and denies direct writes across Course lifecycle states', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const publicDb = testEnv.unauthenticatedContext().firestore();

    for (const courseId of [CANONICAL_COURSE_ID, OPERATED_COURSE_ID]) {
      const courseRef = doc(adminDb, 'courses', courseId);
      const original = (await assertSucceeds(getDoc(courseRef))).data();
      await assertSucceeds(getDoc(doc(publicDb, 'courses', courseId)));
      for (const patch of [
        { title: 'Client edit' },
        { price: 10 },
        { 'scheduleProjection.courseDayCount': 2 },
        { 'capacity.availableSeats': 1 },
        { instructorRosterIds: ['instructor-2'] },
        { lifecycle: 'active' },
        { revision: 100 },
        { 'audit.lastChangedByCommandId': 'command_client' },
        { courseId: deleteField(), revision: deleteField(), audit: deleteField() },
        { provisioningManifestFingerprint: deleteField() },
        { description: 'Additional field' },
        { dataScope: 'test', testSessionId: 'test_session' },
      ]) {
        await assertFails(updateDoc(courseRef, patch));
      }
      await assertFails(setDoc(courseRef, { price: 10 }, { merge: true }));
      await assertFails(
        setDoc(courseRef, {
          dataScope: 'live',
          title: 'Legacy replacement',
          totalSeats: 8,
          availableSeats: 8,
          price: 100,
        })
      );
      await assertFails(deleteDoc(courseRef));
      expect((await getDoc(courseRef)).data()).toEqual(original);
    }
    await assertFails(getDoc(doc(publicDb, 'courses', TEST_COURSE_ID)));
    await assertFails(updateDoc(doc(adminDb, 'courses', TEST_COURSE_ID), { title: 'Client edit' }));
    await assertFails(deleteDoc(doc(adminDb, 'courses', TEST_COURSE_ID)));
  });

  it('denies legacy client creation of canonical identities and shapes', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const newCanonicalId = 'course-client-canonical-create';

    await assertFails(
      setDoc(
        doc(adminDb, 'courses', newCanonicalId),
        canonicalCourseData(newCanonicalId, 'provisioned')
      )
    );
    await assertFails(
      setDoc(
        doc(adminDb, 'courses', `${newCanonicalId}-operated`),
        canonicalCourseData(`${newCanonicalId}-operated`)
      )
    );
  });

  it('requires the legacy update to stay legacy and denies the entire rejected batch', async () => {
    const adminDb = testEnv.authenticatedContext(ADMIN_ID).firestore();
    const legacyRef = doc(adminDb, 'courses', LEGACY_COURSE_ID);
    const before = (await assertSucceeds(getDoc(legacyRef))).data();
    await assertFails(setDoc(legacyRef, canonicalCourseData(LEGACY_COURSE_ID)));
    await assertFails(setDoc(legacyRef, canonicalCourseData(LEGACY_COURSE_ID), { merge: true }));

    const batch = writeBatch(adminDb);
    batch.update(legacyRef, { description: 'Valid legacy edit' });
    batch.update(doc(adminDb, 'courses', OPERATED_COURSE_ID), { price: 10 });
    await assertFails(batch.commit());
    expect((await getDoc(legacyRef)).data()).toEqual(before);
    expect((await getDoc(doc(adminDb, 'courses', OPERATED_COURSE_ID))).data()).toEqual(
      canonicalCourseData(OPERATED_COURSE_ID)
    );
  });

  it('denies Course writes by student, instructor and disabled administrator Accounts', async () => {
    const disabledAdminId = 'disabled-course-admin';
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', INSTRUCTOR_USER_ID), {
        ...userProfile(INSTRUCTOR_USER_ID, 'coach@example.com'),
        instructorId: 'instructor-1',
      });
      await setDoc(doc(db, 'users', disabledAdminId), {
        ...userProfile(disabledAdminId, 'disabled@example.com', 'admin'),
        lifecycle: { status: 'disabled' },
      });
    });
    for (const accountId of [USER_ID, INSTRUCTOR_USER_ID, disabledAdminId]) {
      const db = testEnv.authenticatedContext(accountId).firestore();
      for (const courseId of [OPERATED_COURSE_ID, LEGACY_COURSE_ID]) {
        await assertFails(updateDoc(doc(db, 'courses', courseId), { title: 'Client edit' }));
      }
    }
  });

  it('allows admin client update for legacy courses without canonical marker', async () => {
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    await assertSucceeds(
      updateDoc(doc(adminDb, 'courses', LEGACY_COURSE_ID), {
        description: 'Updated legacy description',
      })
    );
    await assertSucceeds(deleteDoc(doc(adminDb, 'courses', LEGACY_COURSE_ID)));
    await assertSucceeds(
      setDoc(doc(adminDb, 'courses', 'course-new-legacy'), {
        id: 'course-new-legacy',
        dataScope: 'live',
        title: 'New legacy course',
        totalSeats: 4,
        availableSeats: 4,
        price: 100,
        dates: 'December',
      })
    );
    await assertFails(
      setDoc(doc(adminDb, 'courses', 'course-unscoped-legacy'), {
        id: 'course-unscoped-legacy',
        title: 'Old cached client course',
      })
    );
  });
});

describe('course_catalog_content', () => {
  const COURSE_ID = 'course-catalog-1';
  const catalogContent = {
    courseId: COURSE_ID,
    duration: '5 days',
    description: 'Public catalog description',
    dates: '01.12.2026',
    bgImageUrl: 'https://example.com/course.jpg',
    shortDescription: 'Learn carving',
    benefits: ['Small groups', 'Video analysis'],
    faq: [{ q: 'What level?', a: 'Intermediate' }],
  };

  beforeEach(async () => {
    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'course_catalog_content', COURSE_ID), catalogContent);
      await setDoc(
        doc(context.firestore(), 'users', USER_ID),
        userProfile(USER_ID, 'user@example.com')
      );
      await setDoc(
        doc(context.firestore(), 'users', ADMIN_ID),
        userProfile(ADMIN_ID, 'admin@example.com', 'admin')
      );
    });
  });

  it('allows public LIVE reads by id and denies direct collection list', async () => {
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const studentDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();

    await assertSucceeds(getDoc(doc(anonymousDb, 'course_catalog_content', COURSE_ID)));
    await assertSucceeds(getDoc(doc(studentDb, 'course_catalog_content', COURSE_ID)));
    await assertFails(getDocs(query(collection(anonymousDb, 'course_catalog_content'), limit(50))));
    await assertFails(getDocs(query(collection(studentDb, 'course_catalog_content'), limit(50))));
  });

  it('denies client create, update, and delete while keeping canonical courses protected', async () => {
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const studentDb = testEnv
      .authenticatedContext(USER_ID, { email: 'user@example.com' })
      .firestore();
    const adminDb = testEnv
      .authenticatedContext(ADMIN_ID, { email: 'admin@example.com' })
      .firestore();
    const contentRef = doc(studentDb, 'course_catalog_content', COURSE_ID);
    const courseRef = doc(studentDb, 'courses', COURSE_ID);

    await seedData(async (context) => {
      await setDoc(doc(context.firestore(), 'courses', COURSE_ID), {
        title: 'Course',
        totalSeats: 5,
        availableSeats: 5,
        price: 100,
      });
    });

    await assertFails(
      setDoc(doc(anonymousDb, 'course_catalog_content', 'course-catalog-2'), catalogContent)
    );
    await assertFails(setDoc(contentRef, { ...catalogContent, description: 'Tampered copy' }));
    await assertFails(updateDoc(contentRef, { description: 'Student edit' }));
    await assertFails(deleteDoc(contentRef));

    await assertSucceeds(
      setDoc(doc(adminDb, 'course_catalog_content', 'course-catalog-admin'), {
        ...catalogContent,
        courseId: 'course-catalog-admin',
      })
    );

    await assertFails(updateDoc(courseRef, { availableSeats: 999 }));
    await assertFails(setDoc(courseRef, { title: 'Student course write', price: 1 }));
  });
});

describe('admin issue inbox revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_issue_inbox'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_issue_inbox');
    const userRef = doc(userDb, 'admin_runtime', 'admin_issue_inbox');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_issue_inbox');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_issue_inbox');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin lesson bookings revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_lesson_bookings'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_lesson_bookings');
    const userRef = doc(userDb, 'admin_runtime', 'admin_lesson_bookings');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_lesson_bookings');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_lesson_bookings');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin planner revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_planner'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_planner');
    const userRef = doc(userDb, 'admin_runtime', 'admin_planner');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_planner');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_planner');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin courses revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_courses'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_courses');
    const userRef = doc(userDb, 'admin_runtime', 'admin_courses');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_courses');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_courses');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin finance revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_finance'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_finance');
    const userRef = doc(userDb, 'admin_runtime', 'admin_finance');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_finance');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_finance');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin people revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_people'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_people');
    const userRef = doc(userDb, 'admin_runtime', 'admin_people');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_people');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_people');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin booking change requests revision signal', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(
        doc(db, 'users', INSTRUCTOR_USER_ID),
        userProfile(INSTRUCTOR_USER_ID, 'instructor@example.com')
      );
      await setDoc(doc(db, 'admin_runtime', 'admin_booking_change_requests'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('allows admin read and denies student, instructor, unauth read and all client writes', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const instructorDb = testEnv
      .authenticatedContext(INSTRUCTOR_USER_ID, { email: 'instructor@example.com' })
      .firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_booking_change_requests');
    const userRef = doc(userDb, 'admin_runtime', 'admin_booking_change_requests');
    const instructorRef = doc(instructorDb, 'admin_runtime', 'admin_booking_change_requests');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_booking_change_requests');

    await assertSucceeds(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(instructorRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(adminRef, { revision: 11 }));
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(updateDoc(userRef, { revision: 11 }));
    await assertFails(deleteDoc(userRef));
    await assertFails(
      setDoc(instructorRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(updateDoc(instructorRef, { revision: 11 }));
    await assertFails(deleteDoc(instructorRef));
    await assertFails(
      setDoc(anonymousRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('admin runtime unknown revision document', () => {
  beforeEach(async () => {
    await seedData(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', USER_ID), userProfile(USER_ID, 'user@example.com'));
      await setDoc(doc(db, 'admin_runtime', 'admin_unknown_signal'), {
        revision: 10,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      });
    });
  });

  it('denies admin and non-admin read and all client writes for an unknown documentId', async () => {
    const adminDb = testEnv
      .authenticatedContext(OWNER_ID, { email: 'owner@example.com' })
      .firestore();
    const userDb = testEnv.authenticatedContext(USER_ID, { email: 'user@example.com' }).firestore();
    const anonymousDb = testEnv.unauthenticatedContext().firestore();
    const adminRef = doc(adminDb, 'admin_runtime', 'admin_unknown_signal');
    const userRef = doc(userDb, 'admin_runtime', 'admin_unknown_signal');
    const anonymousRef = doc(anonymousDb, 'admin_runtime', 'admin_unknown_signal');

    await assertFails(getDoc(adminRef));
    await assertFails(getDoc(userRef));
    await assertFails(getDoc(anonymousRef));
    await assertFails(
      setDoc(adminRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } })
    );
    await assertFails(deleteDoc(adminRef));
    await assertFails(setDoc(userRef, { revision: 11, updatedAt: { seconds: 2, nanoseconds: 0 } }));
    await assertFails(deleteDoc(anonymousRef));
  });
});

describe('lesson-level-settings-permissions', () => {
  it('allows public reads and denies every direct client mutation including admin', async () => {
    await seedData(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users', ADMIN_ID),
        userProfile(ADMIN_ID, 'admin@example.com', 'admin')
      );
      await setDoc(doc(context.firestore(), 'settings', 'lesson_levels'), { levels: [] });
    });
    for (const uid of [ADMIN_ID, OWNER_ID, USER_ID, null]) {
      const db = (
        uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext()
      ).firestore();
      const ref = doc(db, 'settings', 'lesson_levels');
      await assertSucceeds(getDoc(ref));
      await assertFails(setDoc(ref, { levels: [] }));
      await assertFails(updateDoc(ref, { levels: [] }));
      await assertFails(deleteDoc(ref));
    }
    await seedData(async (context) =>
      deleteDoc(doc(context.firestore(), 'settings', 'lesson_levels'))
    );
    await assertFails(
      setDoc(doc(testEnv.authenticatedContext(ADMIN_ID).firestore(), 'settings', 'lesson_levels'), {
        levels: [],
      })
    );
  });
});

describe('Kaspi configuration server-only access', () => {
  it('denies anonymous, user, owner and administrator configuration mutations', async () => {
    await seedData(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users', ADMIN_ID),
        userProfile(ADMIN_ID, 'admin@example.com', 'admin')
      );
      await setDoc(doc(context.firestore(), 'payment_configuration', 'kaspi_manual'), {
        enabled: false,
      });
    });
    for (const uid of [ADMIN_ID, OWNER_ID, USER_ID, null]) {
      const db = (
        uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext()
      ).firestore();
      const ref = doc(db, 'payment_configuration', 'kaspi_manual');
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { enabled: true }));
      await assertFails(updateDoc(ref, { enabled: true }));
      await assertFails(deleteDoc(ref));
      await assertFails(
        setDoc(doc(db, 'payment_configuration/kaspi_manual/actions/forged'), { enabled: true })
      );
    }
  });
});

describe('school time zone settings authorization', () => {
  it('allows only admins to merge timezone and preserves unrelated resort fields', async () => {
    await seedData(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users', ADMIN_ID),
        userProfile(ADMIN_ID, 'admin@example.com', 'admin')
      );
      await setDoc(doc(context.firestore(), 'resort_data/config'), {
        nameEn: 'Preserved',
        timeZone: 'Asia/Almaty',
        slides: ['preserved'],
      });
    });
    for (const uid of [USER_ID, INSTRUCTOR_USER_ID, null]) {
      const db = (
        uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext()
      ).firestore();
      await assertSucceeds(getDoc(doc(db, 'resort_data/config')));
      await assertFails(
        setDoc(doc(db, 'resort_data/config'), { timeZone: 'UTC' }, { merge: true })
      );
    }
    const db = testEnv.authenticatedContext(ADMIN_ID).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'resort_data/config'), { timeZone: 'Europe/Paris' }, { merge: true })
    );
    expect((await getDoc(doc(db, 'resort_data/config'))).data()).toEqual({
      nameEn: 'Preserved',
      timeZone: 'Europe/Paris',
      slides: ['preserved'],
    });
  });
});
