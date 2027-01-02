import { z } from 'zod';
import { ParticipantAvatarUrlSchema } from '../accountParticipantAccess';
import { IdempotencyKeySchema } from '../commands/commandContext';
import {
  AccountIdSchema,
  ActorRefSchema,
  AdminIssueIdSchema,
  AttendanceIdSchema,
  BookingChangeRequestIdSchema,
  BookingIdSchema,
  InstructorIdSchema,
  ParticipantIdSchema,
  PaymentIdSchema,
} from '../identifiers';
import {
  AdminIssueKindSchema,
  AdminIssueLifecycleStatusSchema,
  AdminIssueSeveritySchema,
  AttendanceRecorderSchema,
  AttendanceStatusSchema,
} from '../courseEnrollmentAttendanceAdminIssue';
import { GuestIdentityLinkUnavailableReasonSchema } from '../guestIdentityLinkingPolicy';
import { GuestContactDetailsSchema } from '../guestContact';
import {
  BookingLessonNotesSchema,
  BookingLifecycleStatusSchema,
  BookingOriginSchema,
  BookingPartyKindSchema,
  LessonDifficultySchema,
} from '../bookingOccurrenceProposalChange';
import { GuestPaymentSummarySchema, PaymentStatusSchema } from '../paymentWallet';
import { LessonBookingReadModelAuthorizedActionsSchema as LessonBookingAuthorizedActionsSchema } from './readModelAuthorizedActions';
import { bookingInstructorAttendanceWindowEnd } from '../bookingAttendancePolicy';
import {
  AggregateRevisionSchema,
  CanonicalTimestampSchema,
  IanaTimeZoneSchema,
  KztMinorUnitsSchema,
  compareCanonicalTimestamps,
  type CanonicalTimestamp,
} from '../primitives';

export const LESSON_BOOKING_READ_SCOPES = [
  'account_hot',
  'account_history',
  'account_calendar_month',
  'instructor_hot',
  'instructor_history',
  'guest_single',
  'admin_hot',
  'admin_pending_guest',
  'admin_history',
  'admin_outcome_totals',
  'admin_detail',
] as const;
export type LessonBookingReadScope = (typeof LESSON_BOOKING_READ_SCOPES)[number];

export const LessonBookingReadScopeSchema = z.enum(LESSON_BOOKING_READ_SCOPES);

export const LESSON_BOOKING_READ_MODEL_PAGE_SIZE_DEFAULT = 25;
export const LESSON_BOOKING_READ_MODEL_PAGE_SIZE_MAX = 25;
/** Half-open calendar month windows are at most ~31 days; 40d covers DST. */
export const LESSON_BOOKING_CALENDAR_MONTH_RANGE_MAX_SECONDS = 40 * 24 * 60 * 60;

export const LessonBookingReadModelParticipantProjectionSchema = z
  .object({
    participantId: ParticipantIdSchema,
    displayName: z.string().trim().min(1).max(200),
    avatarUrl: ParticipantAvatarUrlSchema.optional(),
    selfAccountId: AccountIdSchema.optional(),
  })
  .strict();

export type LessonBookingReadModelParticipantProjection = z.output<
  typeof LessonBookingReadModelParticipantProjectionSchema
>;

export const LessonBookingReadModelInstructorProjectionSchema = z
  .object({
    instructorId: InstructorIdSchema,
    displayName: z.string().trim().min(1).max(200),
    avatarUrl: z.string().trim().min(1).max(2_048).optional(),
  })
  .strict();

export type LessonBookingReadModelInstructorProjection = z.output<
  typeof LessonBookingReadModelInstructorProjectionSchema
>;

export const LessonBookingReadModelOccurrenceProjectionSchema = z
  .object({
    startsAt: CanonicalTimestampSchema,
    endsAt: CanonicalTimestampSchema,
    timeZone: IanaTimeZoneSchema,
    durationMinutes: z
      .number()
      .finite()
      .int()
      .positive()
      .max(24 * 60),
  })
  .strict();

export type LessonBookingReadModelOccurrenceProjection = z.output<
  typeof LessonBookingReadModelOccurrenceProjectionSchema
>;

export const LessonBookingReadModelLifecycleProjectionSchema = z
  .object({
    status: BookingLifecycleStatusSchema,
    reservationExpiresAt: CanonicalTimestampSchema.optional(),
    requestedAt: CanonicalTimestampSchema.optional(),
    cancelledAt: CanonicalTimestampSchema.optional(),
    completedAt: CanonicalTimestampSchema.optional(),
    noShowAt: CanonicalTimestampSchema.optional(),
    reasonCode: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type LessonBookingReadModelLifecycleProjection = z.output<
  typeof LessonBookingReadModelLifecycleProjectionSchema
>;

export const LessonBookingReadModelPaymentPresentationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('visible'),
      paymentStatus: PaymentStatusSchema,
      paymentRevision: AggregateRevisionSchema,
      price: KztMinorUnitsSchema,
    })
    .strict(),
  z.object({ kind: z.literal('withheld') }).strict(),
]);

export type LessonBookingReadModelPaymentPresentation = z.output<
  typeof LessonBookingReadModelPaymentPresentationSchema
>;

export const LessonBookingAdminParticipantProjectionSchema = z
  .object({
    participantId: ParticipantIdSchema,
    displayName: z.string().trim().min(1).max(200),
    skillLevel: z.string().trim().min(1).max(64).optional(),
    discipline: z.enum(['ski', 'snowboard']),
    age: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('unknown') }).strict(),
      z
        .object({
          kind: z.literal('birth_date'),
          birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
        .strict(),
      z
        .object({
          kind: z.literal('age_years'),
          years: z.number().finite().int().min(0).max(125),
        })
        .strict(),
    ]),
  })
  .strict();

export const LessonBookingAdminAccountIdentitySchema = z
  .object({
    accountId: AccountIdSchema,
    displayName: z.string().trim().min(1).max(200),
  })
  .strict();

export const LessonBookingAdminPaymentAccountingSchema = z
  .object({
    paymentId: PaymentIdSchema,
    status: PaymentStatusSchema,
    revision: AggregateRevisionSchema,
    currency: z.literal('KZT'),
    originalPrice: KztMinorUnitsSchema,
    price: KztMinorUnitsSchema,
    paid: KztMinorUnitsSchema,
    refunded: KztMinorUnitsSchema,
    retained: KztMinorUnitsSchema,
    settled: KztMinorUnitsSchema,
    writtenOff: KztMinorUnitsSchema,
    outstanding: KztMinorUnitsSchema,
    payerWalletBalance: KztMinorUnitsSchema.optional(),
  })
  .strict();

export const LessonBookingAdminCancellationFinancialProjectionSchema = z
  .object({
    timing: z.enum(['direct_cancel', 'pending_request', 'after_start_rejected']),
    maximumRefund: KztMinorUnitsSchema,
    suggestedRefund: KztMinorUnitsSchema,
  })
  .strict();

export const LessonBookingAdminIssueSummarySchema = z
  .object({
    issueId: AdminIssueIdSchema,
    kind: AdminIssueKindSchema,
    severity: AdminIssueSeveritySchema,
    lifecycleStatus: AdminIssueLifecycleStatusSchema,
    revision: AggregateRevisionSchema,
    blocksOutcome: z.boolean(),
    blocksDelivery: z.boolean(),
    updatedAt: CanonicalTimestampSchema,
  })
  .strict();

export const LessonBookingAdminOpenChangeRequestSummarySchema = z
  .object({
    requestId: BookingChangeRequestIdSchema,
    revision: AggregateRevisionSchema,
    requestType: z.literal('instructor_unavailable'),
    reason: z.string().trim().min(1).max(2_000),
    createdAt: CanonicalTimestampSchema,
  })
  .strict();

export const LessonBookingAdminAttendancePresentationSchema = z
  .object({
    participantId: ParticipantIdSchema,
    attendanceId: AttendanceIdSchema.optional(),
    attendanceStatus: AttendanceStatusSchema.optional(),
    revision: AggregateRevisionSchema.optional(),
    recordedBy: AttendanceRecorderSchema.optional(),
    recordedAt: CanonicalTimestampSchema.optional(),
    lastChangedBy: AttendanceRecorderSchema.optional(),
    updatedAt: CanonicalTimestampSchema.optional(),
    authorizedActions: z
      .object({
        canRecordPresent: z.boolean(),
        canRecordAbsent: z.boolean(),
        reasonRequired: z.literal(true),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    const evidenceFields = [
      value.attendanceId,
      value.attendanceStatus,
      value.revision,
      value.recordedBy,
      value.recordedAt,
      value.lastChangedBy,
      value.updatedAt,
    ];
    const presentCount = evidenceFields.filter((field) => field !== undefined).length;
    if (presentCount !== 0 && presentCount !== evidenceFields.length) {
      context.addIssue({
        code: 'custom',
        path: ['attendanceId'],
        message: 'Attendance evidence must be projected completely or represented as missing',
      });
    }
  });

export const LessonBookingAdminAuthorizedActionsSchema = z
  .object({
    canConfirmGuest: z.literal(false),
    canRecordGuestPayment: z.boolean(),
    canPayFromWallet: z.boolean().default(false),
    canDirectCancel: z.boolean(),
    canReschedule: z.boolean(),
    canChangeInstructor: z.boolean(),
    canChangeDuration: z.boolean(),
    canRecordAttendance: z.boolean(),
    canFinalizeAttendance: z.boolean().default(false),
    canResolveCancellation: z.boolean(),
    canResolveAttendanceOutcome: z.boolean(),
    canLinkGuestToAccount: z.boolean(),
  })
  .strict();

export const LessonBookingAdminProjectionSchema = z
  .object({
    guestContact: GuestContactDetailsSchema.optional(),
    participants: z.array(LessonBookingAdminParticipantProjectionSchema).min(1),
    attribution: z
      .object({
        bookingOrigin: BookingOriginSchema,
        bookedBy: ActorRefSchema,
      })
      .strict(),
    payer: LessonBookingAdminAccountIdentitySchema.optional(),
    payment: LessonBookingAdminPaymentAccountingSchema,
    cancellationFinancial: LessonBookingAdminCancellationFinancialProjectionSchema,
    relatedIssues: z.array(LessonBookingAdminIssueSummarySchema).max(50),
    relatedOpenChangeRequests: z.array(LessonBookingAdminOpenChangeRequestSummarySchema).max(8),
    attendance: z.array(LessonBookingAdminAttendancePresentationSchema).min(1),
    scheduleRevision: AggregateRevisionSchema,
    serviceParticipantIds: z.array(ParticipantIdSchema).min(1),
    authorizedActions: LessonBookingAdminAuthorizedActionsSchema,
    guestIdentityLinkUnavailableReason: GuestIdentityLinkUnavailableReasonSchema.optional(),
  })
  .strict();

export type LessonBookingAdminProjection = z.output<typeof LessonBookingAdminProjectionSchema>;

export const LessonBookingInstructorAttendancePresentationSchema = z
  .object({
    participantId: ParticipantIdSchema,
    attendanceStatus: AttendanceStatusSchema.optional(),
    revision: AggregateRevisionSchema.optional(),
    authorizedActions: z
      .object({
        canRecordPresent: z.boolean(),
        canRecordAbsent: z.boolean(),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    const hasStatus = value.attendanceStatus !== undefined;
    const hasRevision = value.revision !== undefined;
    if (hasStatus !== hasRevision) {
      context.addIssue({
        code: 'custom',
        path: ['attendanceStatus'],
        message: 'Instructor Attendance evidence must include both status and revision, or neither',
      });
    }
  });

export type LessonBookingInstructorAttendancePresentation = z.output<
  typeof LessonBookingInstructorAttendancePresentationSchema
>;

/**
 * Student-visible Attendance projection for Participants the calling Account manages.
 * Unrelated group-party members are omitted (no status, identity extras, or revision).
 * Missing Attendance is represented by omitting `attendanceStatus`.
 */
export const LessonBookingManagedParticipantAttendanceSchema = z
  .object({
    participantId: ParticipantIdSchema,
    attendanceStatus: AttendanceStatusSchema.optional(),
  })
  .strict();

export type LessonBookingManagedParticipantAttendance = z.output<
  typeof LessonBookingManagedParticipantAttendanceSchema
>;

export const LessonBookingReadModelSchema = z
  .object({
    bookingId: BookingIdSchema,
    revision: AggregateRevisionSchema,
    partyKind: BookingPartyKindSchema,
    participantIds: z.array(ParticipantIdSchema).min(1),
    participants: z.array(LessonBookingReadModelParticipantProjectionSchema).min(1),
    instructor: LessonBookingReadModelInstructorProjectionSchema,
    occurrence: LessonBookingReadModelOccurrenceProjectionSchema,
    lifecycle: LessonBookingReadModelLifecycleProjectionSchema,
    bookingOrigin: BookingOriginSchema,
    authorizedActions: LessonBookingAuthorizedActionsSchema,
    clientExercisedCapability: z.enum(['account_owner', 'parent_guardian']).optional(),
    paymentPresentation: LessonBookingReadModelPaymentPresentationSchema.optional(),
    guestPaymentSummary: GuestPaymentSummarySchema.optional(),
    discipline: z.enum(['ski', 'snowboard']).optional(),
    difficulty: LessonDifficultySchema.optional(),
    notes: BookingLessonNotesSchema,
    /** Credential-scoped guest profile; hydrated from the existing Participant read. */
    guestParticipantProfile: LessonBookingAdminParticipantProjectionSchema.extend({
      revision: AggregateRevisionSchema,
    }).optional(),
    attendance: z.array(LessonBookingInstructorAttendancePresentationSchema).min(1).optional(),
    /**
     * Frozen occurrence service party. Account scopes populate this for participant stats.
     * Instructor/Admin/guest may omit it; callers then use `participantIds`.
     */
    serviceParticipantIds: z.array(ParticipantIdSchema).min(1).optional(),
    /**
     * Account-scope only. Attendance rows for managed Participants in the service party.
     * Never includes unmanaged group members.
     */
    managedParticipantAttendance: z
      .array(LessonBookingManagedParticipantAttendanceSchema)
      .optional(),
    admin: LessonBookingAdminProjectionSchema.optional(),
    updatedAt: CanonicalTimestampSchema,
  })
  .strict();

export type LessonBookingReadModel = z.output<typeof LessonBookingReadModelSchema>;

export const LessonBookingReadModelCursorSchema = z
  .object({
    scope: LessonBookingReadScopeSchema.optional(),
    updatedAtSeconds: z.number().int().nonnegative(),
    updatedAtNanoseconds: z.number().int().nonnegative().max(999_999_999),
    bookingId: BookingIdSchema,
  })
  .strict();

export type LessonBookingReadModelCursor = z.output<typeof LessonBookingReadModelCursorSchema>;

export const QueryLessonBookingReadModelsInputSchema = z
  .object({
    scope: LessonBookingReadScopeSchema,
    pageSize: z.number().int().positive().max(LESSON_BOOKING_READ_MODEL_PAGE_SIZE_MAX).optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
    bookingId: BookingIdSchema.optional(),
    rangeStart: CanonicalTimestampSchema.optional(),
    rangeEnd: CanonicalTimestampSchema.optional(),
    guestActionNonce: z.string().trim().min(1).max(256).optional(),
    guestActionSignature: z.string().trim().min(1).max(256).optional(),
    guestStatusNonce: z.string().trim().min(1).max(256).optional(),
    guestStatusSignature: z.string().trim().min(1).max(256).optional(),
    guestStatusExpiresAt: CanonicalTimestampSchema.optional(),
    idempotencyKey: IdempotencyKeySchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    const anyGuestStatusField =
      input.guestStatusNonce !== undefined ||
      input.guestStatusSignature !== undefined ||
      input.guestStatusExpiresAt !== undefined;
    if (input.scope !== 'guest_single' && anyGuestStatusField) {
      context.addIssue({
        code: 'custom',
        path: ['guestStatusNonce'],
        message: 'Guest status credential is only allowed for guest_single scope',
      });
    }
    if (
      input.scope === 'guest_single' &&
      anyGuestStatusField &&
      (!input.guestStatusNonce || !input.guestStatusSignature || !input.guestStatusExpiresAt)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['guestStatusNonce'],
        message: 'Guest status credential must be complete',
      });
    }
    if (input.scope !== 'account_calendar_month') {
      if (input.rangeStart !== undefined || input.rangeEnd !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['rangeStart'],
          message: 'rangeStart/rangeEnd are only allowed for account_calendar_month scope',
        });
      }
    }
    if (input.scope === 'account_calendar_month') {
      if (!input.rangeStart) {
        context.addIssue({
          code: 'custom',
          path: ['rangeStart'],
          message: 'rangeStart is required for account_calendar_month scope',
        });
      }
      if (!input.rangeEnd) {
        context.addIssue({
          code: 'custom',
          path: ['rangeEnd'],
          message: 'rangeEnd is required for account_calendar_month scope',
        });
      }
      if (input.rangeStart && input.rangeEnd) {
        if (compareCanonicalTimestamps(input.rangeStart, input.rangeEnd) >= 0) {
          context.addIssue({
            code: 'custom',
            path: ['rangeEnd'],
            message: 'rangeStart must be earlier than rangeEnd',
          });
        }
        if (
          input.rangeEnd.seconds - input.rangeStart.seconds >
          LESSON_BOOKING_CALENDAR_MONTH_RANGE_MAX_SECONDS
        ) {
          context.addIssue({
            code: 'custom',
            path: ['rangeEnd'],
            message: 'Calendar month range exceeds the maximum allowed duration',
          });
        }
      }
      if (input.bookingId !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'bookingId is not allowed for account_calendar_month scope',
        });
      }
      if (input.pageSize !== undefined || input.cursor !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['scope'],
          message: 'Pagination is not allowed for account_calendar_month scope',
        });
      }
      if (input.guestActionNonce !== undefined || input.guestActionSignature !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['guestActionNonce'],
          message: 'Guest credential is not allowed for account_calendar_month scope',
        });
      }
    }
    if (input.scope === 'guest_single') {
      if (!input.bookingId) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'bookingId is required for guest_single scope',
        });
      }
      if (
        (!input.guestActionNonce || !input.guestActionSignature) &&
        (!input.guestStatusNonce || !input.guestStatusSignature || !input.guestStatusExpiresAt)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['guestActionNonce'],
          message: 'Guest credential is required for guest_single scope',
        });
      }
    }
    if (input.scope === 'account_hot' || input.scope === 'account_history') {
      if (input.bookingId !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'bookingId is not allowed for account scopes',
        });
      }
    }
    if (input.scope === 'instructor_hot' || input.scope === 'instructor_history') {
      if (input.bookingId !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'bookingId is not allowed for instructor scopes',
        });
      }
      if (input.guestActionNonce !== undefined || input.guestActionSignature !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['guestActionNonce'],
          message: 'Guest credential is not allowed for instructor scopes',
        });
      }
    }
    if (input.scope === 'admin_detail') {
      if (!input.bookingId) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'bookingId is required for admin_detail scope',
        });
      }
      if (
        input.pageSize !== undefined ||
        input.cursor !== undefined ||
        input.guestActionNonce !== undefined ||
        input.guestActionSignature !== undefined
      ) {
        context.addIssue({
          code: 'custom',
          path: ['scope'],
          message: 'List pagination and guest credentials are not allowed for admin_detail scope',
        });
      }
    }
    if (
      input.scope === 'admin_outcome_totals' &&
      (input.pageSize !== undefined ||
        input.cursor !== undefined ||
        input.bookingId !== undefined ||
        input.guestActionNonce !== undefined ||
        input.guestActionSignature !== undefined)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['scope'],
        message: 'admin_outcome_totals scope takes no other fields',
      });
    }
    if (
      input.scope === 'admin_hot' ||
      input.scope === 'admin_pending_guest' ||
      input.scope === 'admin_history'
    ) {
      if (input.bookingId !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'bookingId is not allowed for Admin list scopes',
        });
      }
      if (input.guestActionNonce !== undefined || input.guestActionSignature !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['guestActionNonce'],
          message: 'Guest credentials are not allowed for Admin list scopes',
        });
      }
    }
  });

export type QueryLessonBookingReadModelsInput = z.output<
  typeof QueryLessonBookingReadModelsInputSchema
>;

/** Lifetime count of LIVE lessons by final state. One lesson counts once, whatever its party. */
export const LessonBookingOutcomeTotalsSchema = z
  .object({
    completed: z.number().int().nonnegative(),
    noShow: z.number().int().nonnegative(),
  })
  .strict();

export type LessonBookingOutcomeTotals = z.output<typeof LessonBookingOutcomeTotalsSchema>;

export const QueryLessonBookingReadModelsResultSchema = z
  .object({
    scope: LessonBookingReadScopeSchema,
    items: z.array(LessonBookingReadModelSchema),
    nextCursor: z.string().trim().min(1).max(512).optional(),
    hasMore: z.boolean(),
    /** `admin_outcome_totals` only. */
    outcomeTotals: LessonBookingOutcomeTotalsSchema.optional(),
  })
  .strict();

export type QueryLessonBookingReadModelsResult = z.output<
  typeof QueryLessonBookingReadModelsResultSchema
>;

export function encodeLessonBookingReadModelCursor(cursor: LessonBookingReadModelCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeLessonBookingReadModelCursor(
  encoded: string
): LessonBookingReadModelCursor | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const result = LessonBookingReadModelCursorSchema.safeParse(parsed);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function mergeRevisionAwareReadModel<T extends { readonly revision: number }>(
  cached: T | undefined,
  incoming: T
): T {
  if (!cached) return incoming;
  return incoming.revision >= cached.revision ? incoming : cached;
}

/**
 * Half-open calendar window intersection:
 * `startsAt < rangeEnd && endsAt >= rangeStart`.
 */
export function lessonBookingIntersectsCalendarRange(input: {
  readonly startsAt: CanonicalTimestamp;
  readonly endsAt: CanonicalTimestamp;
  readonly rangeStart: CanonicalTimestamp;
  readonly rangeEnd: CanonicalTimestamp;
}): boolean {
  return (
    compareCanonicalTimestamps(input.startsAt, input.rangeEnd) < 0 &&
    compareCanonicalTimestamps(input.endsAt, input.rangeStart) >= 0
  );
}

export function isLessonBookingHot(input: {
  readonly lifecycleStatus: LessonBookingReadModelLifecycleProjection['status'];
  readonly endsAt: CanonicalTimestamp;
  readonly now: CanonicalTimestamp;
}): boolean {
  if (
    input.lifecycleStatus === 'cancelled' ||
    input.lifecycleStatus === 'completed' ||
    input.lifecycleStatus === 'no_show'
  ) {
    return false;
  }
  const endsAtSeconds = input.endsAt.seconds;
  const endsAtNanos = input.endsAt.nanoseconds;
  const nowSeconds = input.now.seconds;
  const nowNanos = input.now.nanoseconds;
  if (endsAtSeconds < nowSeconds) return false;
  if (endsAtSeconds === nowSeconds && endsAtNanos < nowNanos) return false;
  return true;
}

export function isInstructorLessonBookingHot(input: {
  readonly lifecycleStatus: LessonBookingReadModelLifecycleProjection['status'];
  readonly endsAt: CanonicalTimestamp;
  readonly now: CanonicalTimestamp;
}): boolean {
  if (
    input.lifecycleStatus === 'cancelled' ||
    input.lifecycleStatus === 'completed' ||
    input.lifecycleStatus === 'no_show'
  ) {
    return false;
  }
  if (input.lifecycleStatus === 'confirmed') {
    return (
      compareCanonicalTimestamps(input.now, bookingInstructorAttendanceWindowEnd(input.endsAt)) <= 0
    );
  }
  return isLessonBookingHot(input);
}
