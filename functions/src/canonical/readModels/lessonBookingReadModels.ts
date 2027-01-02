import {
  BookingIdSchema,
  BOOKING_LIFECYCLE_STATUSES,
  ATTENDANCE_IDENTITY_STRATEGY_VERSION,
  attendanceIdFromBookingIdentity,
  CanonicalTimestampSchema,
  KztMinorUnitsSchema,
  calculateFullPaidRefundAmount,
  evaluateParticipantManagementAccess,
  evaluateClientCancellationTiming,
  resolveClientCallableCapabilityFromPartyAuthorities,
  isConfirmedBooking,
  evaluateGuestManualPaymentAcceptance,
  isInstructorLessonBookingHot,
  isLessonBookingHot,
  isPendingCancellationBooking,
  isAdministratorRescheduleEligibleBooking,
  isRescheduleEligibleBooking,
  normalizeFirestoreDocument,
  ParticipantManagementSchema,
  paymentIdFromBookingId,
  paymentIdMatchesSubject,
  isPaymentFullyFundedForService,
  refundableRetainedAmount,
  evaluateLessonBookingAuthorizedActions,
  evaluateInstructorLessonBookingAuthorizedActions,
  evaluateInstructorBookingAttendanceActions,
  sanitizeParticipantProfileForInstructor,
  evaluateAdminGuestBookingIdentityLinkAvailability,
  type Account,
  type AccountId,
  type AdminIssue,
  type Booking,
  type InstructorId,
  type LessonBookingAdminProjection,
  type LessonBookingReadModel,
  type LessonBookingReadModelCursor,
  type LessonBookingReadModelInstructorProjection,
  type LessonBookingReadModelLifecycleProjection,
  type LessonBookingReadModelOccurrenceProjection,
  type LessonBookingReadModelParticipantProjection,
  type LessonBookingReadModelPaymentPresentation,
  type Participant,
  type ParticipantManagement,
  type Payment,
  type QueryLessonBookingReadModelsInput,
  type QueryLessonBookingReadModelsResult,
  type ReadModelAdministratorActor,
  compareCanonicalTimestamps,
  decodeLessonBookingReadModelCursor,
  encodeLessonBookingReadModelCursor,
  LESSON_BOOKING_READ_MODEL_PAGE_SIZE_DEFAULT,
  LESSON_BOOKING_READ_MODEL_PAGE_SIZE_MAX,
  lessonBookingIntersectsCalendarRange,
  timestampFromDate,
  guestSubjectIdFromBookingId,
  resolveGuestLessonReservationExpiresAt,
  type Attendance,
  type AttendanceId,
  type CanonicalTimestamp,
  type ParticipantId,
  isLiveCanonicalRecord,
} from '@ski-academy/shared-domain';
import type { Firestore, Query, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { parseAdminIssue } from '../adminIssues';
import { verifyGuestActionCredentialPartsAuthoritative } from '../bookings/guestCredentialVerification';
import { parseBooking, parseInstructorCatalog } from '../bookings/bookingStore';
import { parseGuestContact } from '../guestContact/guestContactStore';
import { openChangeRequestsFromDocs } from '../bookings/bookingChangeRequestStore';
import { parseAttendance } from '../bookings/attendanceStore';
import { parsePayment, parseWallet } from '../finance/financeStore';
import {
  parseAccount,
  parseParticipant,
  parseParticipantManagement,
} from '../participantAccess/participantAccessStore';
import { buildParticipantAccessTopology } from '../participantAccess/participantAccessAuthorization';
import {
  loadActiveParticipantBlocksForPair,
  participantBlockIdsForPair,
} from './participantBlockReadSupport';
import {
  createReadModelRequestContext,
  type ReadModelRequestContext,
} from './readModelRequestContext';
import { parseIfLive } from './readModelScope';
import { countLessonOutcomeTotals } from './lessonOutcomeTotals';

export interface LessonBookingReadAuthorizationContext {
  readonly account?: Account;
  readonly participantManagement: readonly ParticipantManagement[];
  readonly participants: readonly Participant[];
}

export class InvalidLessonBookingReadCursorError extends Error {
  constructor() {
    super('The lesson Booking cursor is invalid for this query.');
    this.name = 'InvalidLessonBookingReadCursorError';
  }
}

/**
 * Account lesson authorization topology (T32.9R.M1):
 *
 * For each managed Participant that may authorize a Booking:
 * - Account must exist and be lifecycle-active (evaluator: account_inactive / unauthorized)
 * - management.kind === 'managed' and management.status === 'active'
 * - management belongs to current Account and points at that Participant
 * - Participant must exist, be lifecycle-active, and its management pointer must
 *   match the active management document
 * - ended/history management rows never authorize
 *
 * Active management is loaded with accountId + status == active and paged to
 * completeness. There is no domain maximum of active managed Participants per
 * Account; limit(50) is only a physical page size.
 *
 * Participant documents remain required for evaluator pointer/lifecycle checks.
 * They are request-memoized so booking enrichment does not re-read them.
 */
export async function loadLessonBookingReadAuthorizationContext(
  firestore: Firestore,
  accountId: AccountId,
  readContext: ReadModelRequestContext = createReadModelRequestContext(firestore)
): Promise<LessonBookingReadAuthorizationContext> {
  const accountSnap = await readContext.account(accountId);
  const accountData = parseAccount(accountSnap.data() as Record<string, unknown> | undefined);

  const managementDocs = await readContext.allActiveManagementForAccount(accountId);

  const participantManagement: ParticipantManagement[] = [];
  for (const doc of managementDocs) {
    const parsed = parseParticipantManagement(doc.data() as Record<string, unknown> | undefined);
    if (parsed && parsed.status === 'active' && parsed.accountId === accountId) {
      participantManagement.push(parsed);
    }
  }

  const participantSnaps = await readContext.loadParticipants(
    participantManagement.map((management) => management.participantId)
  );
  const participants: Participant[] = [];
  for (const participantSnap of participantSnaps) {
    const participant = parseParticipant(
      participantSnap.data() as Record<string, unknown> | undefined
    );
    if (participant) {
      participants.push(participant);
    }
  }

  return {
    account: accountData,
    participantManagement,
    participants,
  };
}

export function canAccountViewLessonBookingService(
  context: LessonBookingReadAuthorizationContext,
  accountId: AccountId,
  booking: Booking
): boolean {
  if (!context.account || context.account.accountId !== accountId) {
    return false;
  }

  for (const participantId of booking.party.participantIds) {
    const management = context.participantManagement.find(
      (record) => record.participantId === participantId
    );
    const participant = context.participants.find(
      (record) => record.participantId === participantId
    );
    if (!management || !participant) {
      continue;
    }
    const scopedTopology = buildParticipantAccessTopology({
      account: context.account,
      participant,
      management,
    });
    const decision = evaluateParticipantManagementAccess(scopedTopology, {
      accountId,
      participantId,
    });
    if (decision.allowed) {
      return true;
    }
  }
  return false;
}

export function canAccountViewLessonBookingFinancial(
  accountId: AccountId,
  booking: Booking,
  payment: Payment | undefined
): boolean {
  const payerAccountId = booking.payerAccountId ?? payment?.payerAccountId;
  return payerAccountId !== undefined && payerAccountId === accountId;
}

function durationMinutesFromInterval(start: CanonicalTimestamp, end: CanonicalTimestamp): number {
  const startMs = start.seconds * 1_000 + start.nanoseconds / 1_000_000;
  const endMs = end.seconds * 1_000 + end.nanoseconds / 1_000_000;
  return Math.max(1, Math.round((endMs - startMs) / 60_000));
}

function buildLifecycleProjection(booking: Booking): LessonBookingReadModelLifecycleProjection {
  const lifecycle = booking.lifecycle;
  if (lifecycle.status === 'pending') {
    return {
      status: lifecycle.status,
      reservationExpiresAt: lifecycle.reservationExpiresAt,
    };
  }
  if (lifecycle.status === 'pending_cancellation') {
    return {
      status: lifecycle.status,
      requestedAt: lifecycle.requestedAt,
    };
  }
  if (lifecycle.status === 'cancelled') {
    return {
      status: lifecycle.status,
      cancelledAt: lifecycle.cancelledAt,
      reasonCode: lifecycle.reasonCode,
    };
  }
  if (lifecycle.status === 'completed') {
    return {
      status: lifecycle.status,
      completedAt: lifecycle.completedAt,
    };
  }
  if (lifecycle.status === 'no_show') {
    return {
      status: lifecycle.status,
      noShowAt: lifecycle.noShowAt,
    };
  }
  return { status: lifecycle.status };
}

export function buildPaymentPresentation(
  accountId: AccountId,
  booking: Booking,
  payment: Payment | undefined
): LessonBookingReadModelPaymentPresentation | undefined {
  if (!payment) {
    return undefined;
  }
  if (!canAccountViewLessonBookingFinancial(accountId, booking, payment)) {
    return { kind: 'withheld' };
  }
  return {
    kind: 'visible',
    paymentStatus: payment.paymentStatus,
    paymentRevision: payment.revision,
    price: payment.price,
  };
}

function lessonContentFromBooking(booking: Booking) {
  return {
    ...(booking.difficulty !== undefined ? { difficulty: booking.difficulty } : {}),
    ...(booking.discipline !== undefined ? { discipline: booking.discipline } : {}),
    ...(booking.notes ? { notes: booking.notes } : {}),
  };
}

function resolveParticipantManagement(
  context: LessonBookingReadAuthorizationContext,
  participantId: Participant['participantId']
): { readonly participant: Participant; readonly management: ParticipantManagement } | undefined {
  const management = context.participantManagement.find(
    (record) => record.participantId === participantId
  );
  const participant = context.participants.find((record) => record.participantId === participantId);
  if (!management || !participant) {
    return undefined;
  }
  return { participant, management };
}

function accountManagesParticipant(
  context: LessonBookingReadAuthorizationContext,
  accountId: AccountId,
  participantId: Participant['participantId']
): boolean {
  if (!context.account) {
    return false;
  }
  const resolved = resolveParticipantManagement(context, participantId);
  if (!resolved) {
    return false;
  }
  const scopedTopology = buildParticipantAccessTopology({
    account: context.account,
    participant: resolved.participant,
    management: resolved.management,
  });
  return evaluateParticipantManagementAccess(scopedTopology, {
    accountId,
    participantId,
  }).allowed;
}

function managedServiceParticipantIds(
  booking: Booking,
  accountId: AccountId,
  authContext: LessonBookingReadAuthorizationContext
): readonly Participant['participantId'][] {
  return booking.occurrence.serviceParty.participantIds.filter((participantId) =>
    accountManagesParticipant(authContext, accountId, participantId)
  );
}

function lessonAttendanceId(
  booking: Booking,
  participantId: Participant['participantId']
): AttendanceId {
  return attendanceIdFromBookingIdentity({
    strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
    subjectKind: 'booking',
    occurrenceId: booking.occurrence.occurrenceId,
    participantId,
  });
}

async function loadManagedParticipantAttendanceProjection(
  booking: Booking,
  accountId: AccountId,
  authContext: LessonBookingReadAuthorizationContext,
  readContext: ReadModelRequestContext
): Promise<LessonBookingReadModel['managedParticipantAttendance']> {
  const managedIds = managedServiceParticipantIds(booking, accountId, authContext);
  if (managedIds.length === 0) {
    return [];
  }

  const attendanceSnaps = await Promise.all(
    managedIds.map((participantId) =>
      readContext.attendance(lessonAttendanceId(booking, participantId))
    )
  );

  return managedIds.map((participantId, index) => {
    const snapshot = attendanceSnaps[index]!;
    const record = snapshot.exists
      ? parseAttendance(snapshot.data() as Record<string, unknown>)
      : undefined;
    if (
      snapshot.exists &&
      (!record ||
        record.attendanceId !== snapshot.id ||
        record.subject.subjectKind !== 'booking' ||
        record.subject.bookingId !== booking.bookingId ||
        record.subject.occurrenceId !== booking.occurrence.occurrenceId ||
        record.subject.participantId !== participantId)
    ) {
      throw new Error(`Canonical lesson Booking read integrity failure: attendance/${snapshot.id}`);
    }
    return {
      participantId,
      ...(record ? { attendanceStatus: record.attendanceStatus } : {}),
    };
  });
}

function resolveAccountPartyManagementAccess(
  context: LessonBookingReadAuthorizationContext,
  accountId: AccountId,
  participantIds: readonly Participant['participantId'][]
):
  | Readonly<{
      participant: Participant;
      management: ParticipantManagement;
      authority: 'self' | 'parent_guardian';
      clientExercisedCapability: 'account_owner' | 'parent_guardian';
    }>
  | undefined {
  if (!context.account) {
    return undefined;
  }

  const authorities: ('self' | 'parent_guardian')[] = [];
  let anchorParticipant: Participant | undefined;
  let anchorManagement: ParticipantManagement | undefined;

  for (const participantId of participantIds) {
    const resolved = resolveParticipantManagement(context, participantId);
    if (!resolved) {
      return undefined;
    }
    const scopedTopology = buildParticipantAccessTopology({
      account: context.account,
      participant: resolved.participant,
      management: resolved.management,
    });
    const decision = evaluateParticipantManagementAccess(scopedTopology, {
      accountId,
      participantId,
    });
    if (!decision.allowed) {
      return undefined;
    }
    authorities.push(decision.authority);
    if (!anchorParticipant) {
      anchorParticipant = resolved.participant;
      anchorManagement = resolved.management;
    }
  }

  if (!anchorParticipant || !anchorManagement || authorities.length === 0) {
    return undefined;
  }

  return {
    participant: anchorParticipant,
    management: anchorManagement,
    authority: authorities[0]!,
    clientExercisedCapability: resolveClientCallableCapabilityFromPartyAuthorities(authorities),
  };
}

const INSTRUCTOR_LESSON_DENIED_ACTIONS = {
  canRequestCancellation: false,
  canWithdrawCancellation: false,
  canReschedule: false,
  canCreateChangeRequest: false,
};

function safeAdminAccountIdentity(
  accountId: AccountId,
  data: Record<string, unknown> | undefined
): LessonBookingAdminProjection['payer'] {
  const displayName =
    typeof data?.displayName === 'string' && data.displayName.trim()
      ? data.displayName.trim().slice(0, 200)
      : accountId;
  return { accountId, displayName };
}

async function loadRelatedBookingAdminIssues(
  readContext: ReadModelRequestContext,
  booking: Booking
): Promise<AdminIssue[]> {
  const [docs] = await readContext.loadBookingAdminIssues([booking.bookingId]);
  const issues = (docs ?? []).flatMap((document) => {
    const issue = parseIfLive(document.data(), parseAdminIssue);
    if (!issue) return [];
    if (
      !issue ||
      issue.issueId !== document.id ||
      issue.subjectRef.subjectKind !== 'booking' ||
      issue.subjectRef.bookingId !== booking.bookingId
    ) {
      throw new Error(
        `Canonical lesson Booking read integrity failure: admin_issues/${document.id}`
      );
    }
    return [issue];
  });
  return issues.sort((left, right) => {
    const compared = compareCanonicalTimestamps(right.updatedAt, left.updatedAt);
    return compared !== 0 ? compared : left.issueId.localeCompare(right.issueId);
  });
}

function buildAdminAuthorizedActions(input: {
  readonly booking: Booking;
  readonly participants: readonly Participant[];
  readonly payment: Payment | undefined;
  readonly administratorAccount: Account | undefined;
  readonly now: CanonicalTimestamp;
  readonly recordedAttendance: boolean;
}): {
  readonly authorizedActions: LessonBookingAdminProjection['authorizedActions'];
  readonly guestIdentityLinkUnavailableReason: LessonBookingAdminProjection['guestIdentityLinkUnavailableReason'];
} {
  const accountActive = input.administratorAccount?.lifecycle.status === 'active';
  const participantsActive = input.participants.every(
    (participant) => participant.lifecycle.status === 'active'
  );
  const rescheduleEligible =
    accountActive &&
    participantsActive &&
    isAdministratorRescheduleEligibleBooking(input.booking, input.now);
  const confirmedServiceChangeEligible =
    accountActive && participantsActive && isRescheduleEligibleBooking(input.booking);
  const primaryParticipant = input.participants[0];
  const managedServiceChange =
    confirmedServiceChangeEligible &&
    primaryParticipant?.management.kind === 'managed' &&
    input.payment !== undefined;
  const attendanceLifecycle =
    input.booking.party.kind === 'individual' &&
    (input.booking.lifecycle.status === 'confirmed' ||
      input.booking.lifecycle.status === 'pending_cancellation' ||
      input.booking.lifecycle.status === 'completed' ||
      input.booking.lifecycle.status === 'no_show');
  const outcomeLifecycle = input.booking.lifecycle.status === 'confirmed';
  const servicePartyFrozen = input.booking.occurrence.serviceParty.frozenAt !== undefined;
  const started =
    compareCanonicalTimestamps(input.now, input.booking.occurrence.interval.startsAt) >= 0;
  const ended =
    compareCanonicalTimestamps(input.now, input.booking.occurrence.interval.endsAt) >= 0;
  const guestPendingLifecycle =
    input.booking.lifecycle.status === 'pending' ? input.booking.lifecycle : undefined;
  const canRecordGuestPayment = (() => {
    if (!accountActive || input.payment === undefined || input.payment.outstandingAmount <= 0) {
      return false;
    }
    if (input.booking.attribution.bookingOrigin !== 'guest') {
      return false;
    }
    const lifecycleStatus = input.booking.lifecycle.status;
    if (lifecycleStatus !== 'pending' && lifecycleStatus !== 'confirmed') {
      return false;
    }
    if (lifecycleStatus === 'confirmed') {
      return true;
    }
    return (
      evaluateGuestManualPaymentAcceptance({
        bookingOrigin: input.booking.attribution.bookingOrigin,
        lifecycleStatus,
        reservationExpiresAt: guestPendingLifecycle?.reservationExpiresAt,
        serviceStartsAt: input.booking.occurrence.interval.startsAt,
        now: input.now,
        outstandingAmount: input.payment.outstandingAmount,
      }).outcome === 'accepted'
    );
  })();
  const linkedPayerAccountId = input.booking.payerAccountId ?? input.payment?.payerAccountId;
  const canPayFromWallet = Boolean(
    accountActive &&
    input.payment !== undefined &&
    input.payment.outstandingAmount > 0 &&
    linkedPayerAccountId !== undefined &&
    (input.booking.lifecycle.status === 'pending' || input.booking.lifecycle.status === 'confirmed')
  );
  const linkAvailability = evaluateAdminGuestBookingIdentityLinkAvailability({
    bookingOrigin: input.booking.attribution.bookingOrigin,
    lifecycleStatus: input.booking.lifecycle.status,
    reservationExpiresAt:
      input.booking.lifecycle.status === 'pending'
        ? input.booking.lifecycle.reservationExpiresAt
        : undefined,
    now: input.now,
    partyParticipantIds: input.booking.party.participantIds,
    participants: input.participants,
    recordedAttendance: input.recordedAttendance,
    administratorAccountActive: Boolean(accountActive),
  });

  return {
    authorizedActions: {
      canConfirmGuest: false,
      canRecordGuestPayment,
      canPayFromWallet,
      canDirectCancel:
        accountActive && input.payment !== undefined && isConfirmedBooking(input.booking),
      canReschedule: rescheduleEligible,
      canChangeInstructor: managedServiceChange,
      canChangeDuration: managedServiceChange,
      canRecordAttendance: accountActive && attendanceLifecycle && servicePartyFrozen && started,
      canFinalizeAttendance:
        accountActive &&
        servicePartyFrozen &&
        started &&
        (input.booking.lifecycle.status === 'confirmed' ||
          input.booking.lifecycle.status === 'pending_cancellation'),
      canResolveCancellation:
        accountActive && input.payment !== undefined && isPendingCancellationBooking(input.booking),
      canResolveAttendanceOutcome: accountActive && outcomeLifecycle && ended,
      canLinkGuestToAccount: linkAvailability.canLink,
    },
    guestIdentityLinkUnavailableReason: linkAvailability.reason,
  };
}

function serviceAttendanceIds(booking: Booking): AttendanceId[] {
  return booking.occurrence.serviceParty.participantIds.map((participantId) =>
    lessonAttendanceId(booking, participantId)
  );
}

/**
 * Fills the request context with everything `buildAdminLessonBookingReadModel`
 * reads for a page. The builder stays the only place that checks the records.
 */
async function preloadAdminLessonBookings(
  readContext: ReadModelRequestContext,
  actor: ReadModelAdministratorActor,
  bookings: readonly Booking[]
): Promise<void> {
  if (bookings.length === 0) return;
  const bookingIds = bookings.map((booking) => booking.bookingId);
  const [payments] = await Promise.all([
    readContext.loadPayments(bookings.map((booking) => booking.paymentId)),
    readContext.loadInstructors(bookings.map((booking) => booking.occurrence.instructorId)),
    readContext.loadParticipants(bookings.flatMap((booking) => booking.party.participantIds)),
    readContext.loadAttendances(bookings.flatMap(serviceAttendanceIds)),
    readContext.loadAdminGuestContacts(
      bookings.flatMap((booking) =>
        booking.attribution.bookingOrigin === 'guest'
          ? [{ kind: 'booking' as const, bookingId: booking.bookingId }]
          : []
      )
    ),
    readContext.loadBookingAdminIssues(bookingIds),
    readContext.loadBookingChangeRequests(bookingIds),
    readContext.loadAccounts([
      actor.accountId,
      ...bookings.flatMap((booking) => (booking.payerAccountId ? [booking.payerAccountId] : [])),
    ]),
  ]);
  await readContext.loadAccounts(
    payments.flatMap((snapshot) => {
      const payment = parsePayment(snapshot.data() as Record<string, unknown> | undefined);
      return payment?.payerAccountId ? [payment.payerAccountId] : [];
    })
  );
}

export async function buildAdminLessonBookingReadModel(
  firestore: Firestore,
  actor: ReadModelAdministratorActor,
  booking: Booking,
  options: {
    readonly now?: CanonicalTimestamp;
    readonly readContext?: ReadModelRequestContext;
    readonly includePayerWallet?: boolean;
  } = {}
): Promise<LessonBookingReadModel | undefined> {
  const now = options.now ?? timestampFromDate(new Date());
  const readContext = options.readContext ?? createReadModelRequestContext(firestore);
  const [
    instructorSnap,
    paymentSnap,
    administratorSnap,
    relatedIssues,
    relatedChangeRequestDocs,
    participantSnaps,
    attendanceSnaps,
    guestContactSnap,
  ] = await Promise.all([
    readContext.instructor(booking.occurrence.instructorId),
    readContext.payment(booking.paymentId),
    readContext.account(actor.accountId),
    loadRelatedBookingAdminIssues(readContext, booking),
    readContext.loadBookingChangeRequests([booking.bookingId]),
    Promise.all(
      booking.party.participantIds.map((participantId) => readContext.participant(participantId))
    ),
    Promise.all(
      booking.occurrence.serviceParty.participantIds.map((participantId) => {
        const attendanceId = attendanceIdFromBookingIdentity({
          strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
          subjectKind: 'booking',
          occurrenceId: booking.occurrence.occurrenceId,
          participantId,
        });
        return readContext.attendance(attendanceId);
      })
    ),
    booking.attribution.bookingOrigin === 'guest'
      ? readContext.adminGuestContact({ kind: 'booking', bookingId: booking.bookingId })
      : Promise.resolve(undefined),
  ]);
  const relatedOpenChangeRequests = openChangeRequestsFromDocs(relatedChangeRequestDocs[0] ?? []);
  const guestContact = parseGuestContact(
    guestContactSnap?.data() as Record<string, unknown> | undefined
  );
  const matchingGuestContact =
    guestContact?.subject.kind === 'booking' && guestContact.subject.bookingId === booking.bookingId
      ? guestContact
      : undefined;

  const instructorCatalog = parseInstructorCatalog(
    booking.occurrence.instructorId,
    instructorSnap.data() as Record<string, unknown> | undefined
  );
  if (!instructorCatalog) {
    return undefined;
  }

  const participantRecords: Participant[] = [];
  for (let index = 0; index < booking.party.participantIds.length; index += 1) {
    const participantId = booking.party.participantIds[index]!;
    const snapshot = participantSnaps[index]!;
    const participant = parseParticipant(snapshot.data() as Record<string, unknown> | undefined);
    if (!participant || participant.participantId !== participantId) {
      return undefined;
    }
    participantRecords.push(participant);
  }

  const payment = paymentSnap.exists
    ? parsePayment(paymentSnap.data() as Record<string, unknown>)
    : undefined;
  if (
    !payment ||
    booking.paymentId !== paymentIdFromBookingId(booking.bookingId) ||
    payment.paymentId !== booking.paymentId ||
    !paymentIdMatchesSubject(payment, {
      subjectType: 'booking',
      subjectId: booking.bookingId,
    })
  ) {
    throw new Error(
      `Canonical lesson Booking read integrity failure: payments/${booking.paymentId}`
    );
  }
  if (
    booking.payerAccountId !== undefined &&
    payment?.payerAccountId !== undefined &&
    booking.payerAccountId !== payment.payerAccountId
  ) {
    throw new Error(
      `Canonical lesson Booking read integrity failure: bookings/${booking.bookingId}`
    );
  }

  const payerAccountId = booking.payerAccountId ?? payment?.payerAccountId;
  const payerSnap = payerAccountId ? await readContext.account(payerAccountId) : undefined;
  const payerWalletBalance =
    options.includePayerWallet && payerAccountId && payment.outstandingAmount > 0
      ? await (async () => {
          const walletSnap = await readContext.wallet(payerAccountId);
          const wallet = parseWallet(walletSnap.data() as Record<string, unknown> | undefined);
          if (walletSnap.exists && (!wallet || wallet.accountId !== payerAccountId)) {
            throw new Error(
              `Canonical lesson Booking read integrity failure: users/${payerAccountId}/wallet/state`
            );
          }
          return wallet?.balance ?? KztMinorUnitsSchema.parse(0);
        })()
      : undefined;
  const administratorAccount = parseAccount(
    administratorSnap.data() as Record<string, unknown> | undefined
  );
  const participants = participantRecords.map((participant) => ({
    participantId: participant.participantId,
    displayName: participant.displayName,
  }));
  const started = compareCanonicalTimestamps(now, booking.occurrence.interval.startsAt) >= 0;
  const accountActive = administratorAccount?.lifecycle.status === 'active';
  const attendance = booking.occurrence.serviceParty.participantIds.map((participantId, index) => {
    const snapshot = attendanceSnaps[index]!;
    const record = snapshot.exists
      ? parseAttendance(snapshot.data() as Record<string, unknown>)
      : undefined;
    if (
      snapshot.exists &&
      (!record ||
        record.attendanceId !== snapshot.id ||
        record.subject.subjectKind !== 'booking' ||
        record.subject.bookingId !== booking.bookingId ||
        record.subject.occurrenceId !== booking.occurrence.occurrenceId ||
        record.subject.participantId !== participantId)
    ) {
      throw new Error(`Canonical lesson Booking read integrity failure: attendance/${snapshot.id}`);
    }

    const nonterminal =
      booking.lifecycle.status === 'confirmed' ||
      booking.lifecycle.status === 'pending_cancellation';
    const canRecordPresent = Boolean(
      accountActive &&
      started &&
      ((nonterminal && record?.attendanceStatus !== 'present') ||
        (booking.party.kind === 'individual' &&
          booking.lifecycle.status === 'no_show' &&
          record?.attendanceStatus === 'absent'))
    );
    const canRecordAbsent = Boolean(
      accountActive &&
      started &&
      ((nonterminal && record?.attendanceStatus !== 'absent') ||
        (booking.party.kind === 'individual' &&
          booking.lifecycle.status === 'completed' &&
          record?.attendanceStatus === 'present'))
    );
    return {
      participantId,
      ...(record
        ? {
            attendanceId: record.attendanceId,
            attendanceStatus: record.attendanceStatus,
            revision: record.revision,
            recordedBy: record.recordedBy,
            recordedAt: record.recordedAt,
            lastChangedBy: record.lastChangedBy,
            updatedAt: record.updatedAt,
          }
        : {}),
      authorizedActions: { canRecordPresent, canRecordAbsent, reasonRequired: true as const },
    };
  });
  const occurrence: LessonBookingReadModelOccurrenceProjection = {
    startsAt: booking.occurrence.interval.startsAt,
    endsAt: booking.occurrence.interval.endsAt,
    timeZone: booking.occurrence.timeZone,
    durationMinutes: durationMinutesFromInterval(
      booking.occurrence.interval.startsAt,
      booking.occurrence.interval.endsAt
    ),
  };
  const cancellationRequestAt =
    booking.lifecycle.status === 'pending_cancellation' ? booking.lifecycle.requestedAt : now;
  const cancellationTiming = evaluateClientCancellationTiming({
    requestAt: cancellationRequestAt,
    startAt: booking.occurrence.interval.startsAt,
  });
  const maximumRefund = payment ? refundableRetainedAmount(payment) : KztMinorUnitsSchema.parse(0);
  const suggestedRefund = payment
    ? calculateFullPaidRefundAmount(payment)
    : KztMinorUnitsSchema.parse(0);

  return {
    bookingId: booking.bookingId,
    revision: booking.revision,
    partyKind: booking.party.kind,
    participantIds: [...booking.party.participantIds],
    participants,
    instructor: {
      instructorId: booking.occurrence.instructorId,
      displayName: instructorCatalog.name,
      ...(instructorCatalog.avatarUrl ? { avatarUrl: instructorCatalog.avatarUrl } : {}),
    },
    occurrence,
    lifecycle: buildLifecycleProjection(booking),
    bookingOrigin: booking.attribution.bookingOrigin,
    authorizedActions: INSTRUCTOR_LESSON_DENIED_ACTIONS,
    ...lessonContentFromBooking(booking),
    admin: {
      ...(matchingGuestContact
        ? {
            guestContact: {
              phone: matchingGuestContact.phone,
              ...(matchingGuestContact.email ? { email: matchingGuestContact.email } : {}),
            },
          }
        : {}),
      participants: participantRecords.map((participant) => ({
        participantId: participant.participantId,
        displayName: participant.displayName,
        skillLevel: participant.skillLevel,
        discipline: participant.discipline,
        age: participant.age,
      })),
      attribution: {
        bookingOrigin: booking.attribution.bookingOrigin,
        bookedBy: booking.attribution.bookedBy,
      },
      ...(payerAccountId
        ? {
            payer: safeAdminAccountIdentity(
              payerAccountId,
              payerSnap?.data() as Record<string, unknown> | undefined
            ),
          }
        : {}),
      payment: {
        paymentId: payment.paymentId,
        status: payment.paymentStatus,
        revision: payment.revision,
        currency: payment.currency,
        originalPrice: payment.originalPrice,
        price: payment.price,
        paid: payment.paidAmount,
        refunded: payment.refundedAmount,
        retained: payment.retainedAmount,
        settled: payment.settledAmount,
        writtenOff: payment.writtenOffAmount,
        outstanding: payment.outstandingAmount,
        ...(payerWalletBalance === undefined ? {} : { payerWalletBalance }),
      },
      cancellationFinancial: {
        timing: cancellationTiming,
        maximumRefund,
        suggestedRefund,
      },
      relatedIssues: relatedIssues.map((issue) => ({
        issueId: issue.issueId,
        kind: issue.kind,
        severity: issue.severity,
        lifecycleStatus: issue.lifecycle.status,
        revision: issue.revision,
        blocksOutcome: issue.blocksOutcome,
        blocksDelivery: issue.blocksDelivery,
        updatedAt: issue.updatedAt,
      })),
      relatedOpenChangeRequests: relatedOpenChangeRequests
        .filter((changeRequest) => isLiveCanonicalRecord(changeRequest))
        .map((changeRequest) => ({
          requestId: changeRequest.requestId,
          revision: changeRequest.revision,
          requestType: changeRequest.requestType,
          reason: changeRequest.reason,
          createdAt: changeRequest.createdAt,
        })),
      attendance,
      scheduleRevision: booking.occurrence.scheduleRevision,
      serviceParticipantIds: [...booking.occurrence.serviceParty.participantIds],
      ...(() => {
        const built = buildAdminAuthorizedActions({
          booking,
          participants: participantRecords,
          payment,
          administratorAccount,
          now,
          recordedAttendance: attendance.some(
            (record) =>
              record.attendanceStatus === 'present' || record.attendanceStatus === 'absent'
          ),
        });
        return {
          authorizedActions: {
            ...built.authorizedActions,
            canRecordAttendance: attendance.some(
              (record) =>
                record.authorizedActions.canRecordPresent ||
                record.authorizedActions.canRecordAbsent
            ),
          },
          ...(built.guestIdentityLinkUnavailableReason
            ? {
                guestIdentityLinkUnavailableReason: built.guestIdentityLinkUnavailableReason,
              }
            : {}),
        };
      })(),
    },
    updatedAt: booking.updatedAt,
  };
}

export async function buildLessonBookingReadModel(
  firestore: Firestore,
  accountId: AccountId,
  booking: Booking,
  options: {
    readonly authContext?: LessonBookingReadAuthorizationContext;
    readonly now?: CanonicalTimestamp;
    readonly readContext?: ReadModelRequestContext;
  } = {}
): Promise<LessonBookingReadModel | undefined> {
  const readContext = options.readContext ?? createReadModelRequestContext(firestore);
  const authContext =
    options.authContext ??
    (await loadLessonBookingReadAuthorizationContext(firestore, accountId, readContext));
  const now = options.now ?? timestampFromDate(new Date());

  const instructorSnap = await readContext.instructor(booking.occurrence.instructorId);
  const instructorCatalog = parseInstructorCatalog(
    booking.occurrence.instructorId,
    instructorSnap.data() as Record<string, unknown> | undefined
  );
  if (!instructorCatalog) {
    return undefined;
  }

  const participants: LessonBookingReadModelParticipantProjection[] = [];
  let authorizedActions = INSTRUCTOR_LESSON_DENIED_ACTIONS;
  let clientExercisedCapability: 'account_owner' | 'parent_guardian' | undefined;

  const partyAccess = resolveAccountPartyManagementAccess(
    authContext,
    accountId,
    booking.party.participantIds
  );

  if (partyAccess && authContext.account) {
    const blocks = await loadActiveParticipantBlocksForPair(
      firestore,
      partyAccess.participant.participantId,
      booking.occurrence.instructorId,
      readContext
    );
    const topology = buildParticipantAccessTopology({
      account: authContext.account,
      participant: partyAccess.participant,
      management: partyAccess.management,
      additionalBlocks: blocks,
    });
    authorizedActions = evaluateLessonBookingAuthorizedActions({
      actor: {
        kind: 'account_manager',
        accountId,
        participantManagementId: partyAccess.management.participantManagementId,
        authority: partyAccess.authority,
      },
      account: authContext.account,
      participant: partyAccess.participant,
      management: partyAccess.management,
      booking,
      topology,
      now,
    });
    clientExercisedCapability = partyAccess.clientExercisedCapability;
  }

  for (const participantId of booking.party.participantIds) {
    const fromAuth = authContext.participants.find(
      (record) => record.participantId === participantId
    );
    const participant =
      fromAuth ??
      parseParticipant(
        (await readContext.participant(participantId)).data() as Record<string, unknown> | undefined
      );
    if (!participant) {
      return undefined;
    }
    participants.push({
      participantId: participant.participantId,
      displayName: participant.displayName,
    });
  }

  const paymentSnap = await readContext.payment(booking.paymentId);
  const payment = parsePayment(paymentSnap.data() as Record<string, unknown> | undefined);

  const instructor: LessonBookingReadModelInstructorProjection = {
    instructorId: booking.occurrence.instructorId,
    displayName: instructorCatalog.name,
    ...(instructorCatalog.avatarUrl ? { avatarUrl: instructorCatalog.avatarUrl } : {}),
  };

  const occurrence: LessonBookingReadModelOccurrenceProjection = {
    startsAt: booking.occurrence.interval.startsAt,
    endsAt: booking.occurrence.interval.endsAt,
    timeZone: booking.occurrence.timeZone,
    durationMinutes: durationMinutesFromInterval(
      booking.occurrence.interval.startsAt,
      booking.occurrence.interval.endsAt
    ),
  };

  const managedParticipantAttendance = await loadManagedParticipantAttendanceProjection(
    booking,
    accountId,
    authContext,
    readContext
  );

  return {
    bookingId: booking.bookingId,
    revision: booking.revision,
    partyKind: booking.party.kind,
    participantIds: [...booking.party.participantIds],
    participants,
    instructor,
    occurrence,
    lifecycle: buildLifecycleProjection(booking),
    bookingOrigin: booking.attribution.bookingOrigin,
    authorizedActions,
    ...(clientExercisedCapability ? { clientExercisedCapability } : {}),
    paymentPresentation: buildPaymentPresentation(accountId, booking, payment),
    serviceParticipantIds: [...booking.occurrence.serviceParty.participantIds],
    managedParticipantAttendance,
    ...lessonContentFromBooking(booking),
    updatedAt: booking.updatedAt,
  };
}

/** The same preload for `buildLessonBookingReadModel`: only what this Account may read. */
async function preloadAccountLessonBookings(
  readContext: ReadModelRequestContext,
  accountId: AccountId,
  authContext: LessonBookingReadAuthorizationContext,
  bookings: readonly Booking[]
): Promise<void> {
  if (bookings.length === 0) return;
  await Promise.all([
    readContext.loadInstructors(bookings.map((booking) => booking.occurrence.instructorId)),
    readContext.loadParticipants(bookings.flatMap((booking) => booking.party.participantIds)),
    readContext.loadPayments(bookings.map((booking) => booking.paymentId)),
    readContext.loadAttendances(
      bookings.flatMap((booking) =>
        managedServiceParticipantIds(booking, accountId, authContext).map((participantId) =>
          lessonAttendanceId(booking, participantId)
        )
      )
    ),
    readContext.loadParticipantBlocks(
      bookings.flatMap((booking) => {
        const access = resolveAccountPartyManagementAccess(
          authContext,
          accountId,
          booking.party.participantIds
        );
        return access
          ? participantBlockIdsForPair(
              access.participant.participantId,
              booking.occurrence.instructorId
            )
          : [];
      })
    ),
  ]);
}

/** The same preload for `buildInstructorLessonBookingReadModel`. */
async function preloadInstructorLessonBookings(
  readContext: ReadModelRequestContext,
  instructorId: InstructorId,
  bookings: readonly Booking[]
): Promise<void> {
  if (bookings.length === 0) return;
  const [participants] = await Promise.all([
    readContext.loadParticipants(bookings.flatMap((booking) => booking.party.participantIds)),
    readContext.instructor(instructorId),
    readContext.loadAttendances(bookings.flatMap(serviceAttendanceIds)),
  ]);
  await readContext.loadParticipantManagements(
    participants.flatMap((snapshot) => {
      const participant = parseParticipant(snapshot.data() as Record<string, unknown> | undefined);
      return participant?.management.kind === 'managed'
        ? [participant.management.participantManagementId]
        : [];
    })
  );
}

export async function buildInstructorLessonBookingReadModel(
  firestore: Firestore,
  instructorId: InstructorId,
  booking: Booking,
  readContext: ReadModelRequestContext = createReadModelRequestContext(firestore),
  now: CanonicalTimestamp = timestampFromDate(new Date())
): Promise<LessonBookingReadModel | undefined> {
  if (booking.occurrence.instructorId !== instructorId) {
    return undefined;
  }

  const instructorSnap = await readContext.instructor(instructorId);
  const instructorCatalog = parseInstructorCatalog(
    instructorId,
    instructorSnap.data() as Record<string, unknown> | undefined
  );
  if (!instructorCatalog) {
    return undefined;
  }

  const attendanceSnaps = await Promise.all(
    booking.occurrence.serviceParty.participantIds.map((participantId) => {
      const attendanceId = attendanceIdFromBookingIdentity({
        strategyVersion: ATTENDANCE_IDENTITY_STRATEGY_VERSION,
        subjectKind: 'booking',
        occurrenceId: booking.occurrence.occurrenceId,
        participantId,
      });
      return readContext.attendance(attendanceId);
    })
  );
  const attendancesByParticipantId = new Map<ParticipantId, Attendance>();
  const attendanceRecords: Array<{
    readonly participantId: ParticipantId;
    readonly record: Attendance | undefined;
  }> = [];
  for (let index = 0; index < booking.occurrence.serviceParty.participantIds.length; index += 1) {
    const participantId = booking.occurrence.serviceParty.participantIds[index]!;
    const snapshot = attendanceSnaps[index]!;
    const record = snapshot.exists
      ? parseAttendance(snapshot.data() as Record<string, unknown>)
      : undefined;
    if (
      snapshot.exists &&
      (!record ||
        record.attendanceId !== snapshot.id ||
        record.subject.subjectKind !== 'booking' ||
        record.subject.bookingId !== booking.bookingId ||
        record.subject.occurrenceId !== booking.occurrence.occurrenceId ||
        record.subject.participantId !== participantId)
    ) {
      throw new Error(`Canonical lesson Booking read integrity failure: attendance/${snapshot.id}`);
    }
    if (record) {
      attendancesByParticipantId.set(participantId, record);
    }
    attendanceRecords.push({ participantId, record });
  }

  const participants: LessonBookingReadModelParticipantProjection[] = [];
  for (const participantId of booking.party.participantIds) {
    const participantSnap = await readContext.participant(participantId);
    const participant = parseParticipant(
      participantSnap.data() as Record<string, unknown> | undefined
    );
    if (!participant) {
      return undefined;
    }
    const sanitized = sanitizeParticipantProfileForInstructor(participant);
    const managementSnap =
      participant.management.kind === 'managed'
        ? await readContext.participantManagement(participant.management.participantManagementId)
        : undefined;
    const selfManagement = ParticipantManagementSchema.safeParse(managementSnap?.data());
    participants.push({
      participantId: sanitized.participantId,
      displayName: sanitized.displayName,
      ...(participant.avatarUrl ? { avatarUrl: participant.avatarUrl } : {}),
      ...(selfManagement.success &&
      participant.management.kind === 'managed' &&
      selfManagement.data.participantManagementId ===
        participant.management.participantManagementId &&
      selfManagement.data.participantId === participantId &&
      selfManagement.data.status === 'active' &&
      selfManagement.data.authority === 'self'
        ? { selfAccountId: selfManagement.data.accountId }
        : {}),
    });
  }

  const instructor: LessonBookingReadModelInstructorProjection = {
    instructorId,
    displayName: instructorCatalog.name,
    ...(instructorCatalog.avatarUrl ? { avatarUrl: instructorCatalog.avatarUrl } : {}),
  };

  const occurrence: LessonBookingReadModelOccurrenceProjection = {
    startsAt: booking.occurrence.interval.startsAt,
    endsAt: booking.occurrence.interval.endsAt,
    timeZone: booking.occurrence.timeZone,
    durationMinutes: durationMinutesFromInterval(
      booking.occurrence.interval.startsAt,
      booking.occurrence.interval.endsAt
    ),
  };

  return {
    bookingId: booking.bookingId,
    revision: booking.revision,
    partyKind: booking.party.kind,
    participantIds: [...booking.party.participantIds],
    participants,
    instructor,
    occurrence,
    lifecycle: buildLifecycleProjection(booking),
    bookingOrigin: booking.attribution.bookingOrigin,
    authorizedActions: evaluateInstructorLessonBookingAuthorizedActions({
      instructorId,
      booking,
    }),
    attendance: attendanceRecords.map(({ participantId, record }) => ({
      participantId,
      ...(record
        ? {
            attendanceStatus: record.attendanceStatus,
            revision: record.revision,
          }
        : {}),
      authorizedActions: evaluateInstructorBookingAttendanceActions({
        booking,
        now,
        participantId,
        existingAttendance: record,
        attendancesByParticipantId,
      }),
    })),
    ...lessonContentFromBooking(booking),
    updatedAt: booking.updatedAt,
  };
}

function compareBookingReadOrder(left: Booking, right: Booking): number {
  const updatedCompare = compareCanonicalTimestamps(left.updatedAt, right.updatedAt);
  if (updatedCompare !== 0) {
    return -updatedCompare;
  }
  return left.bookingId.localeCompare(right.bookingId);
}

function isAfterCursor(booking: Booking, cursor: LessonBookingReadModelCursor): boolean {
  const updatedCompare = compareCanonicalTimestamps(booking.updatedAt, {
    seconds: cursor.updatedAtSeconds,
    nanoseconds: cursor.updatedAtNanoseconds,
  });
  if (updatedCompare < 0) {
    return true;
  }
  if (updatedCompare > 0) {
    return false;
  }
  // Tie-break must match compareBookingReadOrder / Firestore orderBy(bookingId, 'asc'):
  // after cursor ⇒ strictly greater bookingId when updatedAt is equal.
  return booking.bookingId > cursor.bookingId;
}

function adminListQuery(bookings: Query, cursor: LessonBookingReadModelCursor | undefined): Query {
  let query: Query = bookings
    .orderBy('updatedAt.seconds', 'desc')
    .orderBy('updatedAt.nanoseconds', 'desc')
    .orderBy('bookingId', 'asc');
  if (cursor) {
    query = query.startAfter(
      cursor.updatedAtSeconds,
      cursor.updatedAtNanoseconds,
      cursor.bookingId
    );
  }
  return query;
}

/**
 * Current lessons only. Without the filters every page of the list would also scan
 * finished lessons, and the number of pages would grow with the whole history.
 * `isLessonBookingHot` stays the authority: it also compares nanoseconds.
 */
function currentBookingsQuery(bookings: Query, now: CanonicalTimestamp): Query {
  const currentStatuses = BOOKING_LIFECYCLE_STATUSES.filter((lifecycleStatus) =>
    isLessonBookingHot({ lifecycleStatus, endsAt: now, now })
  );
  return bookings
    .where('lifecycle.status', 'in', currentStatuses)
    .where('occurrence.interval.endsAt.seconds', '>=', now.seconds);
}

/** Same membership as course `admin_pending_guest`: guest origin + pending lifecycle. */
function adminPendingGuestListQuery(
  firestore: Firestore,
  cursor: LessonBookingReadModelCursor | undefined
): Query {
  let query: Query = firestore
    .collection('bookings')
    .where('attribution.bookingOrigin', '==', 'guest')
    .where('lifecycle.status', '==', 'pending')
    .orderBy('updatedAt.seconds', 'desc')
    .orderBy('updatedAt.nanoseconds', 'desc')
    .orderBy('bookingId', 'asc');
  if (cursor) {
    query = query.startAfter(
      cursor.updatedAtSeconds,
      cursor.updatedAtNanoseconds,
      cursor.bookingId
    );
  }
  return query;
}

function instructorListQuery(
  firestore: Firestore,
  instructorId: InstructorId,
  cursor: LessonBookingReadModelCursor | undefined
): Query {
  let query: Query = firestore
    .collection('bookings')
    .where('occurrence.instructorId', '==', instructorId)
    .orderBy('updatedAt.seconds', 'desc')
    .orderBy('updatedAt.nanoseconds', 'desc')
    .orderBy('bookingId', 'asc');
  if (cursor) {
    query = query.startAfter(
      cursor.updatedAtSeconds,
      cursor.updatedAtNanoseconds,
      cursor.bookingId
    );
  }
  return query;
}

function cursorFromBookingDocument(
  document: QueryDocumentSnapshot
): LessonBookingReadModelCursor | undefined {
  const normalized = normalizeFirestoreDocument(document.data() as Record<string, unknown>);
  const updatedAt = CanonicalTimestampSchema.safeParse(normalized?.updatedAt);
  const bookingId = BookingIdSchema.safeParse(normalized?.bookingId ?? document.id);
  if (!updatedAt.success || !bookingId.success) {
    return undefined;
  }
  return {
    updatedAtSeconds: updatedAt.data.seconds,
    updatedAtNanoseconds: updatedAt.data.nanoseconds,
    bookingId: bookingId.data,
  };
}

export async function loadAuthorizedAccountBookings(
  firestore: Firestore,
  accountId: AccountId,
  options: {
    readonly authContext?: LessonBookingReadAuthorizationContext;
    readonly readContext?: ReadModelRequestContext;
  } = {}
): Promise<Booking[]> {
  const readContext = options.readContext ?? createReadModelRequestContext(firestore);
  const authContext =
    options.authContext ??
    (await loadLessonBookingReadAuthorizationContext(firestore, accountId, readContext));
  const participantIds = authContext.participantManagement.map(
    (management) => management.participantId
  );
  if (participantIds.length === 0) {
    return [];
  }

  const bookingsById = new Map<string, Booking>();
  const batchSize = 10;
  // Account history must be complete for participant lesson stats. Do not
  // silently cap the authorized universe — client drain paginates this set.
  for (let index = 0; index < participantIds.length; index += batchSize) {
    const batch = participantIds.slice(index, index + batchSize);
    const snapshot = await firestore
      .collection('bookings')
      .where('party.participantIds', 'array-contains-any', batch)
      .get();

    for (const doc of snapshot.docs) {
      const parsed = parseIfLive(doc.data(), parseBooking);
      if (!parsed || parsed.archival?.isDeleted) {
        continue;
      }
      if (!canAccountViewLessonBookingService(authContext, accountId, parsed)) {
        continue;
      }
      bookingsById.set(parsed.bookingId, parsed);
    }
  }

  return [...bookingsById.values()].sort(compareBookingReadOrder);
}

/** Max lesson duration is 24h; look back so month-boundary overlaps are visible. */
export const ACCOUNT_CALENDAR_MONTH_STARTS_AT_LOOKBACK_SECONDS = 24 * 60 * 60;

function compareBookingOccurrenceStart(left: Booking, right: Booking): number {
  const startCompare = compareCanonicalTimestamps(
    left.occurrence.interval.startsAt,
    right.occurrence.interval.startsAt
  );
  if (startCompare !== 0) {
    return startCompare;
  }
  return left.bookingId.localeCompare(right.bookingId);
}

export async function loadAuthorizedAccountBookingsForCalendarRange(
  firestore: Firestore,
  accountId: AccountId,
  range: {
    readonly rangeStart: CanonicalTimestamp;
    readonly rangeEnd: CanonicalTimestamp;
  },
  options: {
    readonly authContext?: LessonBookingReadAuthorizationContext;
    readonly readContext?: ReadModelRequestContext;
  } = {}
): Promise<Booking[]> {
  const readContext = options.readContext ?? createReadModelRequestContext(firestore);
  const authContext =
    options.authContext ??
    (await loadLessonBookingReadAuthorizationContext(firestore, accountId, readContext));
  const participantIds = authContext.participantManagement.map(
    (management) => management.participantId
  );
  if (participantIds.length === 0) {
    return [];
  }

  const lookbackStartSeconds = Math.max(
    0,
    range.rangeStart.seconds - ACCOUNT_CALENDAR_MONTH_STARTS_AT_LOOKBACK_SECONDS
  );
  const bookingsById = new Map<string, Booking>();
  const batchSize = 10;
  for (let index = 0; index < participantIds.length; index += batchSize) {
    const snapshots = await Promise.all(
      participantIds
        .slice(index, index + batchSize)
        .map((participantId) =>
          firestore
            .collection('bookings')
            .where('party.participantIds', 'array-contains', participantId)
            .where('occurrence.interval.startsAt.seconds', '>=', lookbackStartSeconds)
            .where('occurrence.interval.startsAt.seconds', '<', range.rangeEnd.seconds)
            .get()
        )
    );

    for (const doc of snapshots.flatMap((snapshot) => snapshot.docs)) {
      const parsed = parseIfLive(doc.data(), parseBooking);
      if (!parsed || parsed.archival?.isDeleted) {
        continue;
      }
      if (!canAccountViewLessonBookingService(authContext, accountId, parsed)) {
        continue;
      }
      if (
        !lessonBookingIntersectsCalendarRange({
          startsAt: parsed.occurrence.interval.startsAt,
          endsAt: parsed.occurrence.interval.endsAt,
          rangeStart: range.rangeStart,
          rangeEnd: range.rangeEnd,
        })
      ) {
        continue;
      }
      bookingsById.set(parsed.bookingId, parsed);
    }
  }

  return [...bookingsById.values()].sort(compareBookingOccurrenceStart);
}

export async function loadInstructorHotBookings(
  firestore: Firestore,
  instructorId: InstructorId
): Promise<Booking[]> {
  const snapshot = await firestore
    .collection('bookings')
    .where('occurrence.instructorId', '==', instructorId)
    .limit(LESSON_BOOKING_READ_MODEL_PAGE_SIZE_MAX * 4)
    .get();

  const bookings: Booking[] = [];
  for (const doc of snapshot.docs) {
    const parsed = parseIfLive(doc.data(), parseBooking);
    if (!parsed || parsed.archival?.isDeleted) {
      continue;
    }
    bookings.push(parsed);
  }
  return bookings.sort(compareBookingReadOrder);
}

export async function queryLessonBookingReadModels(
  firestore: Firestore,
  input: QueryLessonBookingReadModelsInput,
  options: {
    readonly accountId?: AccountId;
    readonly instructorId?: InstructorId;
    readonly administratorActor?: ReadModelAdministratorActor;
    readonly guestActionSecret?: string;
    readonly now?: Date;
    readonly readContext?: ReadModelRequestContext;
  } = {}
): Promise<QueryLessonBookingReadModelsResult> {
  const readContext = options.readContext ?? createReadModelRequestContext(firestore);
  const pageSize = Math.min(
    input.pageSize ?? LESSON_BOOKING_READ_MODEL_PAGE_SIZE_DEFAULT,
    LESSON_BOOKING_READ_MODEL_PAGE_SIZE_MAX
  );
  const now = timestampFromDate(options.now ?? new Date());
  const cursor = input.cursor ? decodeLessonBookingReadModelCursor(input.cursor) : undefined;
  if (
    input.cursor &&
    (!cursor ||
      (cursor.scope !== undefined && cursor.scope !== input.scope) ||
      ((input.scope === 'admin_hot' ||
        input.scope === 'admin_pending_guest' ||
        input.scope === 'admin_history' ||
        input.scope === 'instructor_hot' ||
        input.scope === 'instructor_history') &&
        cursor.scope !== input.scope))
  ) {
    throw new InvalidLessonBookingReadCursorError();
  }

  if (input.scope === 'admin_detail') {
    const actor = options.administratorActor;
    if (!actor) {
      return { scope: input.scope, items: [], hasMore: false };
    }
    const bookingSnap = await readContext.booking(input.bookingId!);
    const booking = parseBooking(bookingSnap.data() as Record<string, unknown> | undefined);
    if (!booking || booking.archival?.isDeleted || booking.bookingId !== input.bookingId) {
      return { scope: input.scope, items: [], hasMore: false };
    }
    const item = await buildAdminLessonBookingReadModel(firestore, actor, booking, {
      now,
      readContext,
      includePayerWallet: true,
    });
    return {
      scope: input.scope,
      items: item ? [item] : [],
      hasMore: false,
    };
  }

  if (input.scope === 'admin_outcome_totals') {
    if (!options.administratorActor) {
      return { scope: input.scope, items: [], hasMore: false };
    }
    return {
      scope: input.scope,
      items: [],
      hasMore: false,
      outcomeTotals: await countLessonOutcomeTotals(firestore),
    };
  }

  if (input.scope === 'admin_hot' || input.scope === 'admin_history') {
    const actor = options.administratorActor;
    if (!actor) {
      return { scope: input.scope, items: [], hasMore: false };
    }
    const allBookings = firestore.collection('bookings');
    const snapshot = await adminListQuery(
      input.scope === 'admin_hot' ? currentBookingsQuery(allBookings, now) : allBookings,
      cursor
    )
      .limit(pageSize + 1)
      .get();
    const scannedDocuments = snapshot.docs.slice(0, pageSize);
    const bookings = scannedDocuments
      .map((document) => parseIfLive(document.data(), parseBooking))
      .filter(
        (booking): booking is Booking =>
          booking !== undefined && booking.archival?.isDeleted !== true
      );
    const filtered = bookings.filter((booking) => {
      const hot = isLessonBookingHot({
        lifecycleStatus: booking.lifecycle.status,
        endsAt: booking.occurrence.interval.endsAt,
        now,
      });
      return input.scope === 'admin_hot' ? hot : !hot;
    });
    await preloadAdminLessonBookings(readContext, actor, filtered);
    const items = (
      await Promise.all(
        filtered.map((booking) =>
          buildAdminLessonBookingReadModel(firestore, actor, booking, { now, readContext })
        )
      )
    ).filter((item): item is LessonBookingReadModel => item !== undefined);
    const hasMore = snapshot.docs.length > pageSize;
    const lastDocument = scannedDocuments.at(-1);
    const next = lastDocument ? cursorFromBookingDocument(lastDocument) : undefined;
    if (hasMore && !next) {
      throw new InvalidLessonBookingReadCursorError();
    }
    return {
      scope: input.scope,
      items,
      hasMore,
      ...(hasMore && next
        ? {
            nextCursor: encodeLessonBookingReadModelCursor({
              ...next,
              scope: input.scope,
            }),
          }
        : {}),
    };
  }

  if (input.scope === 'admin_pending_guest') {
    const actor = options.administratorActor;
    if (!actor) {
      return { scope: input.scope, items: [], hasMore: false };
    }
    const snapshot = await adminPendingGuestListQuery(firestore, cursor)
      .limit(pageSize + 1)
      .get();
    const scannedDocuments = snapshot.docs.slice(0, pageSize);
    const bookings = scannedDocuments
      .map((document) => parseIfLive(document.data(), parseBooking))
      .filter(
        (booking): booking is Booking =>
          booking !== undefined &&
          booking.archival?.isDeleted !== true &&
          booking.attribution.bookingOrigin === 'guest' &&
          booking.lifecycle.status === 'pending'
      );
    await preloadAdminLessonBookings(readContext, actor, bookings);
    const items = (
      await Promise.all(
        bookings.map((booking) =>
          buildAdminLessonBookingReadModel(firestore, actor, booking, { now, readContext })
        )
      )
    ).filter((item): item is LessonBookingReadModel => item !== undefined);
    const hasMore = snapshot.docs.length > pageSize;
    const lastDocument = scannedDocuments.at(-1);
    const next = lastDocument ? cursorFromBookingDocument(lastDocument) : undefined;
    if (hasMore && !next) {
      throw new InvalidLessonBookingReadCursorError();
    }
    return {
      scope: input.scope,
      items,
      hasMore,
      ...(hasMore && next
        ? {
            nextCursor: encodeLessonBookingReadModelCursor({
              ...next,
              scope: input.scope,
            }),
          }
        : {}),
    };
  }

  if (input.scope === 'guest_single') {
    const guestActionSecret = options.guestActionSecret;
    if (!guestActionSecret?.trim()) {
      return { scope: input.scope, items: [], hasMore: false };
    }

    const bookingId = input.bookingId!;
    const bookingSnap = await readContext.booking(bookingId);
    const booking = parseBooking(bookingSnap.data() as Record<string, unknown> | undefined);
    if (!booking || booking.archival?.isDeleted) {
      return { scope: input.scope, items: [], hasMore: false };
    }

    const guestSubjectId = guestSubjectIdFromBookingId(bookingId);
    const useStatusCredential = Boolean(
      input.guestStatusNonce && input.guestStatusSignature && input.guestStatusExpiresAt
    );
    const verification = verifyGuestActionCredentialPartsAuthoritative({
      secret: guestActionSecret,
      nonce: useStatusCredential ? input.guestStatusNonce! : input.guestActionNonce!,
      signature: useStatusCredential ? input.guestStatusSignature! : input.guestActionSignature!,
      now,
      expectedBookingId: bookingId,
      expectedGuestSubjectId: guestSubjectId,
      expectedPurpose: useStatusCredential
        ? 'read_reservation_status'
        : 'cancel_pending_reservation',
      expiresAt: useStatusCredential
        ? input.guestStatusExpiresAt!
        : booking.lifecycle.status === 'pending'
          ? booking.lifecycle.reservationExpiresAt
          : resolveGuestLessonReservationExpiresAt({
              createdAt: booking.createdAt,
              serviceStartsAt: booking.occurrence.interval.startsAt,
            }),
    });
    if (!verification.valid) {
      return { scope: input.scope, items: [], hasMore: false };
    }

    const readModel = await buildGuestLessonBookingReadModel(firestore, booking, readContext, now);
    return {
      scope: input.scope,
      items: readModel ? [readModel] : [],
      hasMore: false,
    };
  }

  if (input.scope === 'instructor_hot' || input.scope === 'instructor_history') {
    const instructorId = options.instructorId;
    if (!instructorId) {
      return { scope: input.scope, items: [], hasMore: false };
    }

    // Hot/history is derived from lifecycle + occurrence time, so it cannot be
    // expressed as one reliable Firestore predicate. Scan the canonical ordered
    // instructor index until this logical page (plus one look-ahead item) is full.
    // This avoids truncating the instructor's universe before classification.
    const matching: Booking[] = [];
    let scanCursor = cursor;
    let exhausted = false;
    while (matching.length <= pageSize && !exhausted) {
      const snapshot = await instructorListQuery(firestore, instructorId, scanCursor)
        .limit(pageSize)
        .get();
      exhausted = snapshot.docs.length < pageSize;
      for (const document of snapshot.docs) {
        const booking = parseIfLive(document.data(), parseBooking);
        if (!booking || booking.archival?.isDeleted) continue;
        const hot = isInstructorLessonBookingHot({
          lifecycleStatus: booking.lifecycle.status,
          endsAt: booking.occurrence.interval.endsAt,
          now,
        });
        if (input.scope === 'instructor_hot' ? hot : !hot) {
          matching.push(booking);
        }
      }
      const lastScanned = snapshot.docs.at(-1);
      if (!lastScanned) break;
      const nextScanCursor = cursorFromBookingDocument(lastScanned);
      if (!nextScanCursor) {
        throw new InvalidLessonBookingReadCursorError();
      }
      scanCursor = nextScanCursor;
    }

    const page = matching.slice(0, pageSize);
    await preloadInstructorLessonBookings(readContext, instructorId, page);
    const items: LessonBookingReadModel[] = [];
    for (const booking of page) {
      const readModel = await buildInstructorLessonBookingReadModel(
        firestore,
        instructorId,
        booking,
        readContext,
        now
      );
      if (readModel) {
        items.push(readModel);
      }
    }

    const hasMore = matching.length > pageSize;
    const last = page.at(-1);
    const nextCursor =
      hasMore && last
        ? encodeLessonBookingReadModelCursor({
            scope: input.scope,
            updatedAtSeconds: last.updatedAt.seconds,
            updatedAtNanoseconds: last.updatedAt.nanoseconds,
            bookingId: last.bookingId,
          })
        : undefined;

    return {
      scope: input.scope,
      items,
      ...(nextCursor ? { nextCursor } : {}),
      hasMore,
    };
  }

  const accountId = options.accountId;
  if (!accountId) {
    return { scope: input.scope, items: [], hasMore: false };
  }

  const authContext = await loadLessonBookingReadAuthorizationContext(
    firestore,
    accountId,
    readContext
  );

  if (input.scope === 'account_calendar_month') {
    const authorizedBookings = await loadAuthorizedAccountBookingsForCalendarRange(
      firestore,
      accountId,
      { rangeStart: input.rangeStart!, rangeEnd: input.rangeEnd! },
      { authContext, readContext }
    );
    await preloadAccountLessonBookings(readContext, accountId, authContext, authorizedBookings);
    const items: LessonBookingReadModel[] = [];
    for (const booking of authorizedBookings) {
      const readModel = await buildLessonBookingReadModel(firestore, accountId, booking, {
        authContext,
        now,
        readContext,
      });
      if (readModel) {
        items.push(readModel);
      }
    }
    return {
      scope: input.scope,
      items,
      hasMore: false,
    };
  }

  const authorizedBookings = await loadAuthorizedAccountBookings(firestore, accountId, {
    authContext,
    readContext,
  });
  const filtered = authorizedBookings.filter((booking) => {
    const hot = isLessonBookingHot({
      lifecycleStatus: booking.lifecycle.status,
      endsAt: booking.occurrence.interval.endsAt,
      now,
    });
    return input.scope === 'account_hot' ? hot : !hot;
  });

  const afterCursor = cursor
    ? filtered.filter((booking) => isAfterCursor(booking, cursor))
    : filtered;

  const page = afterCursor.slice(0, pageSize);
  await preloadAccountLessonBookings(readContext, accountId, authContext, page);
  const items: LessonBookingReadModel[] = [];
  for (const booking of page) {
    const readModel = await buildLessonBookingReadModel(firestore, accountId, booking, {
      authContext,
      now,
      readContext,
    });
    if (readModel) {
      items.push(readModel);
    }
  }

  const hasMore = afterCursor.length > pageSize;
  const last = page.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeLessonBookingReadModelCursor({
          scope: input.scope,
          updatedAtSeconds: last.updatedAt.seconds,
          updatedAtNanoseconds: last.updatedAt.nanoseconds,
          bookingId: last.bookingId,
        })
      : undefined;

  return {
    scope: input.scope,
    items,
    ...(nextCursor ? { nextCursor } : {}),
    hasMore,
  };
}

async function buildGuestLessonBookingReadModel(
  firestore: Firestore,
  booking: Booking,
  readContext: ReadModelRequestContext,
  now: CanonicalTimestamp
): Promise<LessonBookingReadModel | undefined> {
  const instructorSnap = await readContext.instructor(booking.occurrence.instructorId);
  const instructorCatalog = parseInstructorCatalog(
    booking.occurrence.instructorId,
    instructorSnap.data() as Record<string, unknown> | undefined
  );
  if (!instructorCatalog) {
    return undefined;
  }

  const participants: LessonBookingReadModelParticipantProjection[] = [];
  let guestParticipantProfile: LessonBookingReadModel['guestParticipantProfile'];
  for (const participantId of booking.party.participantIds) {
    const participantSnap = await readContext.participant(participantId);
    const participant = parseParticipant(
      participantSnap.data() as Record<string, unknown> | undefined
    );
    if (!participant) {
      return undefined;
    }
    participants.push({
      participantId: participant.participantId,
      displayName: participant.displayName,
    });
    if (
      booking.party.participantIds.length === 1 &&
      participant.management.kind === 'unmanaged_guest' &&
      participant.audit.createdByCommandId === booking.audit.createdByCommandId
    ) {
      guestParticipantProfile = {
        participantId: participant.participantId,
        displayName: participant.displayName,
        discipline: participant.discipline,
        age: participant.age,
        ...(participant.skillLevel ? { skillLevel: participant.skillLevel } : {}),
        revision: participant.revision,
      };
    }
  }

  const instructor: LessonBookingReadModelInstructorProjection = {
    instructorId: booking.occurrence.instructorId,
    displayName: instructorCatalog.name,
    ...(instructorCatalog.avatarUrl ? { avatarUrl: instructorCatalog.avatarUrl } : {}),
  };

  const occurrence: LessonBookingReadModelOccurrenceProjection = {
    startsAt: booking.occurrence.interval.startsAt,
    endsAt: booking.occurrence.interval.endsAt,
    timeZone: booking.occurrence.timeZone,
    durationMinutes: durationMinutesFromInterval(
      booking.occurrence.interval.startsAt,
      booking.occurrence.interval.endsAt
    ),
  };

  const paymentSnapshot = await readContext.payment(booking.paymentId);
  const payment = parsePayment(paymentSnapshot.data() as Record<string, unknown> | undefined);
  if (
    !payment ||
    payment.paymentId !== booking.paymentId ||
    !paymentIdMatchesSubject(payment, {
      subjectType: 'booking',
      subjectId: booking.bookingId,
    })
  ) {
    throw new Error(
      `Canonical guest Booking read integrity failure: payments/${booking.paymentId}`
    );
  }

  return {
    bookingId: booking.bookingId,
    revision: booking.revision,
    partyKind: booking.party.kind,
    participantIds: [...booking.party.participantIds],
    participants,
    instructor,
    occurrence,
    lifecycle: buildLifecycleProjection(booking),
    bookingOrigin: booking.attribution.bookingOrigin,
    authorizedActions: INSTRUCTOR_LESSON_DENIED_ACTIONS,
    guestPaymentSummary: {
      currency: payment.currency,
      price: payment.price,
      outstandingAmount: payment.outstandingAmount,
      paymentSatisfied: isPaymentFullyFundedForService(payment),
      unpaidCancellationEligible:
        booking.lifecycle.status === 'pending' &&
        payment.paidAmount === 0 &&
        compareCanonicalTimestamps(now, booking.lifecycle.reservationExpiresAt) < 0,
    },
    ...(guestParticipantProfile ? { guestParticipantProfile } : {}),
    ...lessonContentFromBooking(booking),
    updatedAt: booking.updatedAt,
  };
}
