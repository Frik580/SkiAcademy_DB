import type {
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Query,
  QueryDocumentSnapshot,
  QuerySnapshot,
} from 'firebase-admin/firestore';
import {
  type AccountId,
  type AttendanceId,
  type BookingId,
  type CourseEnrollmentId,
  type CourseId,
  type GuestContactSubject,
  guestContactDocumentId,
  type InstructorId,
  type Participant,
  type ParticipantManagementId,
  type ParticipantBlock,
  type PaymentId,
} from '@ski-academy/shared-domain';
import { courseDaysCollectionPath } from '../courses/courseStore';
import { participantBlockPath } from '../participantAccess/participantAccessStore';
import { hideSnapshotUnlessLive, liveQuerySnapshot } from './readModelScope';

/** Firestore `in` operator maximum; enforced here so callers cannot exceed it. */
const ATTENDANCES_FOR_ENROLLMENTS_MAX_IDS = 30;

/**
 * Physical page size for draining active ParticipantManagement rows of one Account.
 * This is not a domain maximum; callers must keep paging until a short page.
 */
export const ACTIVE_ACCOUNT_MANAGEMENT_QUERY_PAGE_SIZE = 50;
const ACCOUNT_MANAGEMENT_PAGE_SIZE = 50;

/** Admin `getAll` batch size; billed read count is unchanged vs per-doc gets. */
const GET_ALL_MAX_IDS = 100;

/** Firestore `in` operator maximum for the per-Booking batch queries. */
const BOOKING_IN_QUERY_MAX_IDS = 30;

/** Documents considered per Booking, by document id. */
const BOOKING_ADMIN_ISSUES_LIMIT = 50;
const BOOKING_CHANGE_REQUESTS_LIMIT = 10;

const ATTENDANCES_FOR_ENROLLMENTS_CONTRACT_VIOLATION =
  'ReadModelRequestContext.attendancesForEnrollments internal contract violation: enrollmentIds must be non-empty and at most 30';

function attendancesForEnrollmentsMemoKey(enrollmentIds: readonly CourseEnrollmentId[]): string {
  return [...enrollmentIds].sort().join('\u001f');
}

/**
 * Promise memoization owned by one callable/read-model invocation.
 *
 * The context deliberately exposes semantic loaders instead of a generic query
 * cache. A rejected Promise remains memoized so concurrent consumers observe
 * the same Firestore/error semantics. The whole context is discarded when the
 * invocation completes.
 */
export class ReadModelRequestContext {
  private readonly accountRecordById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly accountById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly participantById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly managementPageByAccountId = new Map<string, Promise<QuerySnapshot>>();
  private readonly participantManagementById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly instructorById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly courseById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly paymentById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly walletByAccountId = new Map<string, Promise<DocumentSnapshot>>();
  private readonly bookingById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly enrollmentById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly guestContactById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly attendanceById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly participantBlockById = new Map<string, Promise<DocumentSnapshot>>();
  private readonly adminIssuesByBookingId = new Map<string, Promise<QueryDocumentSnapshot[]>>();
  private readonly changeRequestsByBookingId = new Map<string, Promise<QueryDocumentSnapshot[]>>();
  private readonly courseDaysByCourseId = new Map<string, Promise<QuerySnapshot>>();
  private readonly courseAttendanceExistsByCourseId = new Map<string, Promise<boolean>>();
  private readonly attendancesByEnrollmentIds = new Map<string, Promise<QuerySnapshot>>();
  private readonly enrollmentAttendancesByEnrollmentId = new Map<string, Promise<QuerySnapshot>>();
  private readonly allActiveManagementByAccountId = new Map<
    string,
    Promise<QueryDocumentSnapshot[]>
  >();
  private readonly activeManagementByAccountId = new Map<string, Promise<QuerySnapshot>>();
  private readonly activeManagementByParticipantId = new Map<string, Promise<QuerySnapshot>>();
  private readonly linkedAccountByInstructorId = new Map<string, Promise<QuerySnapshot>>();

  constructor(private readonly firestore: Firestore) {}

  private memoize<T>(
    memo: Map<string, Promise<T>>,
    key: string,
    load: () => Promise<T>
  ): Promise<T> {
    const existing = memo.get(key);
    if (existing) return existing;
    const pending = load();
    memo.set(key, pending);
    return pending;
  }

  /**
   * Batches the ids missing from a memo with getAll. Every id gets its own
   * promise, so later single loads reuse the batch and its error.
   */
  private loadBatch<TId extends string>(
    memo: Map<string, Promise<DocumentSnapshot>>,
    ids: readonly TId[],
    ref: (id: TId) => DocumentReference,
    view: (snapshot: DocumentSnapshot) => DocumentSnapshot
  ): Promise<readonly DocumentSnapshot[]> {
    const uniqueIds = [...new Set(ids)];
    const missingIds = uniqueIds.filter((id) => !memo.has(id));
    for (let offset = 0; offset < missingIds.length; offset += GET_ALL_MAX_IDS) {
      const chunk = missingIds.slice(offset, offset + GET_ALL_MAX_IDS);
      const batch = this.firestore.getAll(...chunk.map(ref));
      chunk.forEach((id, index) => {
        const pending = batch.then((snapshots) => view(snapshots[index]!));
        // The caller awaits the batch; an id nobody asks for again must not
        // become an unhandled rejection.
        pending.catch(() => undefined);
        memo.set(id, pending);
      });
    }
    return Promise.all(uniqueIds.map((id) => memo.get(id)!));
  }

  /**
   * Documents of one collection grouped by Booking: one `in` query per 30
   * Bookings instead of one query each. Keeps the per-Booking limit exactly;
   * the result follows `bookingIds`, repeated ids included.
   */
  private loadBookingDocuments(
    memo: Map<string, Promise<QueryDocumentSnapshot[]>>,
    source: { readonly collection: string; readonly field: string; readonly limit: number },
    bookingIds: readonly BookingId[]
  ): Promise<readonly QueryDocumentSnapshot[][]> {
    const { collection, field, limit } = source;
    const loadOne = async (bookingId: BookingId) =>
      (await this.firestore.collection(collection).where(field, '==', bookingId).limit(limit).get())
        .docs;
    const uniqueIds = [...new Set(bookingIds)];
    const missingIds = uniqueIds.filter((id) => !memo.has(id));
    for (let offset = 0; offset < missingIds.length; offset += BOOKING_IN_QUERY_MAX_IDS) {
      const chunk = missingIds.slice(offset, offset + BOOKING_IN_QUERY_MAX_IDS);
      const batchLimit = chunk.length * limit;
      const batch =
        chunk.length === 1
          ? undefined
          : this.firestore.collection(collection).where(field, 'in', chunk).limit(batchLimit).get();
      for (const id of chunk) {
        const pending = batch
          ? batch.then((snapshot) =>
              // A full batch may hide documents of some Bookings: ask exactly.
              snapshot.docs.length >= batchLimit
                ? loadOne(id)
                : snapshot.docs.filter((doc) => doc.get(field) === id).slice(0, limit)
            )
          : loadOne(id);
        pending.catch(() => undefined);
        memo.set(id, pending);
      }
    }
    return Promise.all(bookingIds.map((id) => memo.get(id)!));
  }

  /** The stored Account, TEST included: only for the check that refuses a former TestActor. */
  accountRecord(accountId: AccountId): Promise<DocumentSnapshot> {
    return this.memoize(this.accountRecordById, accountId, async () =>
      this.firestore.collection('users').doc(accountId).get()
    );
  }

  account(accountId: AccountId): Promise<DocumentSnapshot> {
    return this.memoize(this.accountById, accountId, async () =>
      hideSnapshotUnlessLive(await this.accountRecord(accountId))
    );
  }

  async loadAccounts(accountIds: readonly AccountId[]): Promise<void> {
    await this.loadBatch(
      this.accountRecordById,
      accountIds,
      (id) => this.firestore.collection('users').doc(id),
      (snapshot) => snapshot
    );
  }

  participant(participantId: Participant['participantId']): Promise<DocumentSnapshot> {
    return this.memoize(this.participantById, participantId, async () =>
      hideSnapshotUnlessLive(
        await this.firestore.collection('participants').doc(participantId).get()
      )
    );
  }

  /**
   * Request-scoped participant batch. Missing ids are fetched with getAll
   * (latency; billed read count equals one get per missing document) and stored
   * in the same memo as `participant()`, so later enrichment reuses snapshots.
   */
  loadParticipants(
    participantIds: readonly Participant['participantId'][]
  ): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.participantById,
      participantIds,
      (id) => this.firestore.collection('participants').doc(id),
      hideSnapshotUnlessLive
    );
  }

  participantManagement(
    participantManagementId: ParticipantManagementId
  ): Promise<DocumentSnapshot> {
    return this.memoize(this.participantManagementById, participantManagementId, async () =>
      this.firestore.collection('participant_management').doc(participantManagementId).get()
    );
  }

  loadParticipantManagements(
    participantManagementIds: readonly ParticipantManagementId[]
  ): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.participantManagementById,
      participantManagementIds,
      (id) => this.firestore.collection('participant_management').doc(id),
      (snapshot) => snapshot
    );
  }

  instructor(instructorId: InstructorId): Promise<DocumentSnapshot> {
    return this.memoize(this.instructorById, instructorId, async () =>
      hideSnapshotUnlessLive(await this.firestore.collection('instructors').doc(instructorId).get())
    );
  }

  loadInstructors(instructorIds: readonly InstructorId[]): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.instructorById,
      instructorIds,
      (id) => this.firestore.collection('instructors').doc(id),
      hideSnapshotUnlessLive
    );
  }

  course(courseId: CourseId): Promise<DocumentSnapshot> {
    return this.memoize(this.courseById, courseId, async () =>
      hideSnapshotUnlessLive(await this.firestore.collection('courses').doc(courseId).get())
    );
  }

  loadCourses(courseIds: readonly CourseId[]): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.courseById,
      courseIds,
      (id) => this.firestore.collection('courses').doc(id),
      hideSnapshotUnlessLive
    );
  }

  payment(paymentId: PaymentId): Promise<DocumentSnapshot> {
    return this.memoize(this.paymentById, paymentId, async () =>
      hideSnapshotUnlessLive(await this.firestore.collection('payments').doc(paymentId).get())
    );
  }

  loadPayments(paymentIds: readonly PaymentId[]): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.paymentById,
      paymentIds,
      (id) => this.firestore.collection('payments').doc(id),
      hideSnapshotUnlessLive
    );
  }

  wallet(accountId: AccountId): Promise<DocumentSnapshot> {
    return this.memoize(this.walletByAccountId, accountId, async () =>
      hideSnapshotUnlessLive(await this.firestore.doc(`users/${accountId}/wallet/state`).get())
    );
  }

  booking(bookingId: BookingId): Promise<DocumentSnapshot> {
    return this.memoize(this.bookingById, bookingId, async () =>
      hideSnapshotUnlessLive(await this.firestore.collection('bookings').doc(bookingId).get())
    );
  }

  loadBookings(bookingIds: readonly BookingId[]): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.bookingById,
      bookingIds,
      (id) => this.firestore.collection('bookings').doc(id),
      hideSnapshotUnlessLive
    );
  }

  enrollment(enrollmentId: CourseEnrollmentId): Promise<DocumentSnapshot> {
    return this.memoize(this.enrollmentById, enrollmentId, async () =>
      hideSnapshotUnlessLive(
        await this.firestore.collection('course_enrollments').doc(enrollmentId).get()
      )
    );
  }

  adminGuestContact(subject: GuestContactSubject): Promise<DocumentSnapshot> {
    const id = guestContactDocumentId(subject);
    return this.memoize(this.guestContactById, id, async () =>
      hideSnapshotUnlessLive(await this.firestore.collection('guest_contacts').doc(id).get())
    );
  }

  loadAdminGuestContacts(
    subjects: readonly GuestContactSubject[]
  ): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.guestContactById,
      subjects.map(guestContactDocumentId),
      (id) => this.firestore.collection('guest_contacts').doc(id),
      hideSnapshotUnlessLive
    );
  }

  attendance(attendanceId: AttendanceId): Promise<DocumentSnapshot> {
    return this.memoize(this.attendanceById, attendanceId, async () =>
      hideSnapshotUnlessLive(await this.firestore.collection('attendance').doc(attendanceId).get())
    );
  }

  loadAttendances(attendanceIds: readonly AttendanceId[]): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.attendanceById,
      attendanceIds,
      (id) => this.firestore.collection('attendance').doc(id),
      hideSnapshotUnlessLive
    );
  }

  /** Stored AdminIssues of each Booking, not filtered by scope. */
  loadBookingAdminIssues(
    bookingIds: readonly BookingId[]
  ): Promise<readonly QueryDocumentSnapshot[][]> {
    return this.loadBookingDocuments(
      this.adminIssuesByBookingId,
      {
        collection: 'admin_issues',
        field: 'subjectRef.bookingId',
        limit: BOOKING_ADMIN_ISSUES_LIMIT,
      },
      bookingIds
    );
  }

  /** Stored change requests of each Booking, open or not, not filtered by scope. */
  loadBookingChangeRequests(
    bookingIds: readonly BookingId[]
  ): Promise<readonly QueryDocumentSnapshot[][]> {
    return this.loadBookingDocuments(
      this.changeRequestsByBookingId,
      {
        collection: 'booking_change_requests',
        field: 'bookingId',
        limit: BOOKING_CHANGE_REQUESTS_LIMIT,
      },
      bookingIds
    );
  }

  participantBlock(
    participantBlockId: ParticipantBlock['participantBlockId']
  ): Promise<DocumentSnapshot> {
    return this.memoize(this.participantBlockById, participantBlockId, async () =>
      this.firestore.doc(participantBlockPath(participantBlockId)).get()
    );
  }

  loadParticipantBlocks(
    participantBlockIds: readonly ParticipantBlock['participantBlockId'][]
  ): Promise<readonly DocumentSnapshot[]> {
    return this.loadBatch(
      this.participantBlockById,
      participantBlockIds,
      (id) => this.firestore.doc(participantBlockPath(id)),
      (snapshot) => snapshot
    );
  }

  courseDays(courseId: CourseId): Promise<QuerySnapshot> {
    return this.memoize(this.courseDaysByCourseId, courseId, async () =>
      liveQuerySnapshot(await this.firestore.collection(courseDaysCollectionPath(courseId)).get())
    );
  }

  courseHasAttendance(courseId: CourseId): Promise<boolean> {
    return this.memoize(this.courseAttendanceExistsByCourseId, courseId, async () => {
      const courseAttendanceQuery = () =>
        this.firestore.collection('attendance').where('subject.courseId', '==', courseId);
      const [allAttendance, testAttendance] = await Promise.all([
        courseAttendanceQuery().count().get(),
        courseAttendanceQuery().where('dataScope', '==', 'test').count().get(),
      ]);
      return allAttendance.data().count > testAttendance.data().count;
    });
  }

  attendancesForEnrollments(enrollmentIds: readonly CourseEnrollmentId[]): Promise<QuerySnapshot> {
    if (enrollmentIds.length === 0 || enrollmentIds.length > ATTENDANCES_FOR_ENROLLMENTS_MAX_IDS) {
      throw new Error(ATTENDANCES_FOR_ENROLLMENTS_CONTRACT_VIOLATION);
    }
    const key = attendancesForEnrollmentsMemoKey(enrollmentIds);
    return this.memoize(this.attendancesByEnrollmentIds, key, async () =>
      liveQuerySnapshot(
        await this.firestore
          .collection('attendance')
          .where('subject.enrollmentId', 'in', [...enrollmentIds])
          .get()
      )
    );
  }

  enrollmentAttendances(enrollmentId: CourseEnrollmentId): Promise<QuerySnapshot> {
    return this.memoize(this.enrollmentAttendancesByEnrollmentId, enrollmentId, async () =>
      liveQuerySnapshot(
        await this.firestore
          .collection('attendance')
          .where('subject.enrollmentId', '==', enrollmentId)
          .get()
      )
    );
  }

  /**
   * Complete active management topology for one Account.
   *
   * Filters `status == active` in the query so ended/history rows cannot occupy
   * a result page. Pages by `participantManagementId` until exhausted because
   * active managed-participant cardinality is not domain-bounded.
   */
  allActiveManagementForAccount(accountId: AccountId): Promise<QueryDocumentSnapshot[]> {
    return this.memoize(this.allActiveManagementByAccountId, accountId, async () => {
      const collected: QueryDocumentSnapshot[] = [];
      let cursorId: string | undefined;
      for (;;) {
        let query: Query = this.firestore
          .collection('participant_management')
          .where('accountId', '==', accountId)
          .where('status', '==', 'active')
          .orderBy('participantManagementId', 'asc')
          .limit(ACTIVE_ACCOUNT_MANAGEMENT_QUERY_PAGE_SIZE);
        if (cursorId) {
          query = query.startAfter(cursorId);
        }
        const snapshot = await query.get();
        // ParticipantManagement is intentionally unscoped. This loader is
        // keyed to one Account; callers verify each scoped Participant and its
        // management pointer before granting access.
        collected.push(...snapshot.docs);
        if (snapshot.docs.length < ACTIVE_ACCOUNT_MANAGEMENT_QUERY_PAGE_SIZE) {
          break;
        }
        const last = snapshot.docs.at(-1);
        const nextCursorId =
          typeof last?.get('participantManagementId') === 'string'
            ? String(last.get('participantManagementId'))
            : last?.id;
        if (!nextCursorId || nextCursorId === cursorId) {
          break;
        }
        cursorId = nextCursorId;
      }
      return collected;
    });
  }

  /**
   * Starts reading the management of an Account together with the Account itself. It decides
   * nothing: callers await both and check the Account before they use or return anything.
   */
  startActiveManagementForAccount(accountId: AccountId): void {
    // A refused Account is answered without awaiting this read.
    this.allActiveManagementForAccount(accountId).catch(() => undefined);
  }

  /** Management records of one Account for its progress and achievements, of any status. */
  managementPageForAccount(accountId: AccountId): Promise<QuerySnapshot> {
    return this.memoize(this.managementPageByAccountId, accountId, async () =>
      this.firestore
        .collection('participant_management')
        .where('accountId', '==', accountId)
        .limit(ACCOUNT_MANAGEMENT_PAGE_SIZE)
        .get()
    );
  }

  /** See `startActiveManagementForAccount`. */
  startManagementPageForAccount(accountId: AccountId): void {
    this.managementPageForAccount(accountId).catch(() => undefined);
  }

  activeManagementForAccount(accountId: AccountId): Promise<QuerySnapshot> {
    return this.memoize(this.activeManagementByAccountId, accountId, async () =>
      this.firestore
        .collection('participant_management')
        .where('accountId', '==', accountId)
        .where('status', '==', 'active')
        .get()
    );
  }

  activeManagementForParticipant(
    participantId: Participant['participantId']
  ): Promise<QuerySnapshot> {
    return this.memoize(this.activeManagementByParticipantId, participantId, async () =>
      this.firestore
        .collection('participant_management')
        .where('participantId', '==', participantId)
        .where('status', '==', 'active')
        .get()
    );
  }

  linkedAccountForInstructor(instructorId: InstructorId): Promise<QuerySnapshot> {
    return this.memoize(this.linkedAccountByInstructorId, instructorId, async () =>
      liveQuerySnapshot(
        await this.firestore
          .collection('users')
          .where('instructorId', '==', instructorId)
          .limit(2)
          .get()
      )
    );
  }
}

export function createReadModelRequestContext(firestore: Firestore): ReadModelRequestContext {
  return new ReadModelRequestContext(firestore);
}
