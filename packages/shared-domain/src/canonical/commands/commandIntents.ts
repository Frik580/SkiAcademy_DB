import { LevelOperationSchema } from '../participantLevelProgression';
import { z } from 'zod';
import { PublicInstructorPhoneSchema } from '../identityAdministration';
import {
  KaspiCreateRequestIntentSchema,
  SaveKaspiConfigurationIntentSchema,
  KaspiClaimRequestIntentSchema,
  KaspiReviewRequestIntentSchema,
} from '../kaspiManualPayment';
import {
  AccountIdSchema,
  AdminIssueIdSchema,
  AdministrativeAvailabilityBlockIdSchema,
  BookingChangeRequestIdSchema,
  BookingIdSchema,
  BookingProposalIdSchema,
  CourseDayIdSchema,
  CourseEnrollmentIdSchema,
  CourseIdSchema,
  InstructorIdSchema,
  InstructorRelationshipIdSchema,
  MonetaryEventIdSchema,
  ParticipantBlockIdSchema,
  ParticipantIdSchema,
  ParticipantManagementIdSchema,
  PaymentIdSchema,
} from '../identifiers';
import {
  AttendanceStatusSchema,
  GuestCourseCommentSchema,
} from '../courseEnrollmentAttendanceAdminIssue';
import { CourseProvisioningManifestSchema } from '../courseProvisioningManifest';
import { CourseCatalogContentInputSchema } from '../courseCatalogContent';
import { AdministrativeAvailabilityBlockKindSchema } from '../administrativeAvailabilityBlock';
import { MonetaryPaymentEffectSchema } from '../paymentWallet';
import { LessonLevelsPayloadSchema } from '../lessonLevels';
import { MaxParticipantsPerLessonSchema } from '../lessonPricingSettings';
import { InstructorReviewCommentSchema, InstructorReviewRatingSchema } from '../instructorReview';
import {
  ParticipantProgressLevelSchema,
  ParticipantProgressSkillCommentsSchema,
  ParticipantProgressSkillScoresSchema,
} from '../participantProgress';
import { RecordParticipantAchievementsIntentSchema } from '../participantAchievements';
import {
  ParticipantLessonFeedbackItemIdSchema,
  SaveParticipantLessonFeedbackItemsInputSchema,
} from '../participantLessonFeedback';
import { AggregateRevisionSchema, KztMinorUnitsSchema } from '../primitives';
import { GuestBookingCredentialPartsSchema } from '../guestCredential';
import {
  InstructorBioTextSchema,
  instructorSpokenLanguagesSchema,
} from '../instructorSpokenLanguage';
import { ParticipantAvatarUrlSchema } from '../accountParticipantAccess';
import {
  BookingLessonNotesSchema,
  coerceBookingProposalPartyInput,
  LessonDifficultySchema,
} from '../bookingOccurrenceProposalChange';
import { duplicateParticipantIndexes } from '../bookingPartyPolicy';
import type { CommandKind } from './commandKinds';

const bookingTargetIntent = z.object({ bookingId: BookingIdSchema }).strict();
const courseEnrollmentTargetIntent = z
  .object({ courseEnrollmentId: CourseEnrollmentIdSchema })
  .strict();
const bookingProposalTargetIntent = z
  .object({ bookingProposalId: BookingProposalIdSchema })
  .strict();
const bookingChangeRequestTargetIntent = z
  .object({ bookingChangeRequestId: BookingChangeRequestIdSchema })
  .strict();
const participantAgeIntent = z.discriminatedUnion('kind', [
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
]);
const participantProfilePatchIntent = z
  .object({
    participantId: ParticipantIdSchema,
    displayName: z.string().trim().min(1).max(200).optional(),
    age: participantAgeIntent.optional(),
    skillLevel: z.string().trim().min(1).max(64).optional(),
    discipline: z.enum(['ski', 'snowboard']).optional(),
    instructorComment: z.string().trim().min(1).max(2_000).optional(),
    avatarUrl: ParticipantAvatarUrlSchema.optional(),
  })
  .strict()
  .superRefine((intent, context) => {
    const hasPatch =
      intent.displayName !== undefined ||
      intent.age !== undefined ||
      intent.skillLevel !== undefined ||
      intent.discipline !== undefined ||
      intent.instructorComment !== undefined ||
      intent.avatarUrl !== undefined;
    if (!hasPatch) {
      context.addIssue({
        code: 'custom',
        path: [],
        message: 'At least one profile field must be provided',
      });
    }
  });
const instructorRelationshipBasisIntent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('guardian_permission') }).strict(),
  z.object({ kind: z.literal('administration_assignment') }).strict(),
]);
const linkGuestCourseEnrollmentParticipantTargetIntent = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('existing_managed'),
      participantId: ParticipantIdSchema,
    })
    .strict(),
  z.object({ kind: z.literal('promote_guest') }).strict(),
  z
    .object({
      kind: z.literal('create_managed'),
      participantId: ParticipantIdSchema,
      displayName: z.string().trim().min(1).max(200),
      age: participantAgeIntent,
      skillLevel: z.string().trim().min(1).max(64),
      discipline: z.enum(['ski', 'snowboard']),
      instructorComment: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
]);
const positiveKztIntent = KztMinorUnitsSchema.refine(
  (value) => value > 0,
  'Amount must be positive'
);
const providerPaymentSourceKindIntent = z.enum([
  'provider',
  'manual_external',
  'cash',
  'bank_transfer',
]);
const recordProviderPaymentEventIntent = z
  .object({
    paymentId: PaymentIdSchema,
    amount: positiveKztIntent,
    sourceKind: providerPaymentSourceKindIntent,
    providerKind: z.string().trim().min(1).max(64).optional(),
    providerEventId: z.string().trim().min(1).max(128).optional(),
    providerTransactionRef: z.string().trim().min(1).max(128).optional(),
    manualReference: z.string().trim().min(1).max(128).optional(),
    payerAccountId: AccountIdSchema.optional(),
  })
  .strict()
  .superRefine((intent, context) => {
    if (intent.sourceKind === 'provider') {
      if (!intent.providerKind) {
        context.addIssue({
          code: 'custom',
          path: ['providerKind'],
          message: 'providerKind is required for provider source',
        });
      }
      if (!intent.providerEventId) {
        context.addIssue({
          code: 'custom',
          path: ['providerEventId'],
          message: 'providerEventId is required for provider source',
        });
      }
    }
    if (intent.sourceKind === 'manual_external' && !intent.manualReference) {
      context.addIssue({
        code: 'custom',
        path: ['manualReference'],
        message: 'manualReference is required for manual_external source',
      });
    }
  });
const recordManualWalletFundingIntent = z
  .object({
    accountId: AccountIdSchema,
    amount: positiveKztIntent,
    reasonExplanation: z.string().trim().min(1).max(1_000),
  })
  .strict();
const adjustServicePriceIntent = z
  .object({
    paymentId: PaymentIdSchema,
    newPrice: KztMinorUnitsSchema,
    fundingAmount: KztMinorUnitsSchema.optional(),
    walletAccountId: AccountIdSchema.optional(),
    reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict()
  .superRefine((intent, context) => {
    if (intent.fundingAmount !== undefined && intent.fundingAmount <= 0) {
      context.addIssue({
        code: 'custom',
        path: ['fundingAmount'],
        message: 'fundingAmount must be positive when provided',
      });
    }
    if (intent.fundingAmount !== undefined && intent.walletAccountId === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['walletAccountId'],
        message: 'walletAccountId is required when fundingAmount is provided',
      });
    }
  });
const financialCorrectionReasonIntent = z.string().trim().min(1).max(1_000);
const recordFinancialCorrectionIntent = z.discriminatedUnion('correctionKind', [
  z
    .object({
      correctionKind: z.literal('admin_refund'),
      paymentId: PaymentIdSchema,
      amount: positiveKztIntent,
      expectedPaymentRevision: AggregateRevisionSchema,
      walletAccountId: AccountIdSchema.optional(),
      expectedWalletRevision: AggregateRevisionSchema.optional(),
      manualExternalReference: z.string().trim().min(1).max(128).optional(),
      adminIssueId: AdminIssueIdSchema.optional(),
      expectedAdminIssueRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: financialCorrectionReasonIntent,
    })
    .strict(),
  z
    .object({
      correctionKind: z.literal('write_off'),
      paymentId: PaymentIdSchema,
      amount: positiveKztIntent,
      expectedPaymentRevision: AggregateRevisionSchema,
      adminIssueId: AdminIssueIdSchema.optional(),
      expectedAdminIssueRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: financialCorrectionReasonIntent,
    })
    .strict(),
  z
    .object({
      correctionKind: z.literal('reverse_write_off'),
      paymentId: PaymentIdSchema,
      amount: positiveKztIntent,
      expectedPaymentRevision: AggregateRevisionSchema,
      adminIssueId: AdminIssueIdSchema.optional(),
      expectedAdminIssueRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: financialCorrectionReasonIntent,
    })
    .strict(),
  z
    .object({
      correctionKind: z.literal('compensating_event'),
      paymentId: PaymentIdSchema,
      correctsEventId: MonetaryEventIdSchema,
      paymentEffect: MonetaryPaymentEffectSchema,
      expectedPaymentRevision: AggregateRevisionSchema,
      walletBalanceDelta: z.number().finite().int().optional(),
      walletAccountId: AccountIdSchema.optional(),
      expectedWalletRevision: AggregateRevisionSchema.optional(),
      adminIssueId: AdminIssueIdSchema.optional(),
      expectedAdminIssueRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: financialCorrectionReasonIntent,
    })
    .strict(),
]);
const recordAuditCorrectionIntent = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('reconcile_payment'),
      paymentId: PaymentIdSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal('reconcile_wallet'),
      accountId: AccountIdSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal('rebuild_payment_projection'),
      paymentId: PaymentIdSchema,
      expectedPaymentRevision: AggregateRevisionSchema,
      reasonExplanation: financialCorrectionReasonIntent,
    })
    .strict(),
  z
    .object({
      operation: z.literal('rebuild_wallet_projection'),
      accountId: AccountIdSchema,
      expectedWalletRevision: AggregateRevisionSchema,
      reasonExplanation: financialCorrectionReasonIntent,
    })
    .strict(),
]);

const guestParticipantProofIntent = z.union([
  z.object({
    bookingId: BookingIdSchema,
    credential: GuestBookingCredentialPartsSchema,
  }).strict(),
  z.object({
    courseEnrollmentId: CourseEnrollmentIdSchema,
    credential: GuestBookingCredentialPartsSchema,
  }).strict(),
]);

export const CommandIntentSchemaByKind = {
  create_confirmed_booking: z
    .object({
      bookingId: BookingIdSchema,
      instructorId: InstructorIdSchema,
      participantIds: z.array(ParticipantIdSchema).min(1),
      payerAccountId: AccountIdSchema.optional(),
      discipline: z.enum(['ski', 'snowboard']).optional(),
      difficulty: LessonDifficultySchema.optional(),
      notes: BookingLessonNotesSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict(),
  create_guest_booking_request: z
    .object({
      bookingId: BookingIdSchema,
      instructorId: InstructorIdSchema,
      participantIds: z.array(ParticipantIdSchema).length(1),
      guestParticipantProof: guestParticipantProofIntent.optional(),
      discipline: z.enum(['ski', 'snowboard']).optional(),
      difficulty: LessonDifficultySchema.optional(),
      notes: BookingLessonNotesSchema,
    })
    .strict(),
  confirm_guest_booking: bookingTargetIntent,
  confirm_guest_course_enrollment: courseEnrollmentTargetIntent,
  link_guest_booking_to_account: z
    .object({
      bookingId: BookingIdSchema,
      participantId: ParticipantIdSchema,
      guestLinkCredential: GuestBookingCredentialPartsSchema.optional(),
    })
    .strict(),
  link_guest_booking_to_account_as_administrator: z
    .object({
      bookingId: BookingIdSchema,
      targetAccountId: AccountIdSchema,
      targetParticipantId: ParticipantIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  request_booking_cancellation: bookingTargetIntent,
  withdraw_booking_cancellation_request: bookingTargetIntent,
  resolve_booking_cancellation: z
    .object({
      bookingId: BookingIdSchema,
      decision: z.enum(['approve', 'reject', 'direct_cancel']),
      refundAmount: KztMinorUnitsSchema.optional(),
      expectedPaymentRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
      manualExternalReference: z.string().trim().min(1).max(128).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      if (intent.decision === 'reject') {
        if (intent.refundAmount !== undefined) {
          context.addIssue({
            code: 'custom',
            path: ['refundAmount'],
            message: 'refundAmount is not allowed when rejecting cancellation',
          });
        }
        if (intent.expectedPaymentRevision !== undefined) {
          context.addIssue({
            code: 'custom',
            path: ['expectedPaymentRevision'],
            message: 'expectedPaymentRevision is not allowed when rejecting cancellation',
          });
        }
        return;
      }

      if (intent.refundAmount === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['refundAmount'],
          message: 'refundAmount is required for approve and direct_cancel',
        });
      }
      if (intent.expectedPaymentRevision === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['expectedPaymentRevision'],
          message: 'expectedPaymentRevision is required for approve and direct_cancel',
        });
      }
    }),
  reschedule_booking: z
    .object({
      bookingId: BookingIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict(),
  change_booking_instructor: z
    .object({
      bookingId: BookingIdSchema,
      instructorId: InstructorIdSchema,
      fundingAmount: KztMinorUnitsSchema.optional(),
      walletAccountId: AccountIdSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      if (intent.fundingAmount !== undefined && intent.fundingAmount <= 0) {
        context.addIssue({
          code: 'custom',
          path: ['fundingAmount'],
          message: 'fundingAmount must be positive when provided',
        });
      }
      if (intent.fundingAmount !== undefined && intent.walletAccountId === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['walletAccountId'],
          message: 'walletAccountId is required when fundingAmount is provided',
        });
      }
    }),
  change_booking_duration: z
    .object({
      bookingId: BookingIdSchema,
      durationMinutes: z
        .number()
        .finite()
        .int()
        .positive()
        .max(24 * 60),
      fundingAmount: KztMinorUnitsSchema.optional(),
      walletAccountId: AccountIdSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      if (intent.fundingAmount !== undefined && intent.fundingAmount <= 0) {
        context.addIssue({
          code: 'custom',
          path: ['fundingAmount'],
          message: 'fundingAmount must be positive when provided',
        });
      }
      if (intent.fundingAmount !== undefined && intent.walletAccountId === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['walletAccountId'],
          message: 'walletAccountId is required when fundingAmount is provided',
        });
      }
    }),
  change_booking_party: z
    .object({
      bookingId: BookingIdSchema,
      participantIdsToAdd: z.array(ParticipantIdSchema).optional(),
      participantIdsToRemove: z.array(ParticipantIdSchema).optional(),
      refundPercentBasisPoints: z.number().int().min(0).max(10_000).optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      const addCount = intent.participantIdsToAdd?.length ?? 0;
      const removeCount = intent.participantIdsToRemove?.length ?? 0;
      if (addCount === 0 && removeCount === 0) {
        context.addIssue({
          code: 'custom',
          path: [],
          message: 'At least one participant add or remove must be provided',
        });
      }
      const addSet = new Set(intent.participantIdsToAdd ?? []);
      const removeSet = new Set(intent.participantIdsToRemove ?? []);
      for (const participantId of addSet) {
        if (removeSet.has(participantId)) {
          context.addIssue({
            code: 'custom',
            path: ['participantIdsToAdd'],
            message: 'Participant cannot be both added and removed in one command',
          });
        }
      }
      if (intent.refundPercentBasisPoints !== undefined && removeCount === 0) {
        context.addIssue({
          code: 'custom',
          path: ['refundPercentBasisPoints'],
          message: 'refundPercentBasisPoints is only valid for participant removal',
        });
      }
    }),
  rollback_unpaid_booking_party_additions: bookingTargetIntent,
  record_booking_attendance: z
    .object({
      bookingId: BookingIdSchema,
      participantId: ParticipantIdSchema,
      attendanceStatus: AttendanceStatusSchema,
      expectedAttendanceRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
  finalize_booking_attendance: z
    .object({
      bookingId: BookingIdSchema,
      attendance: z
        .array(
          z
            .object({
              participantId: ParticipantIdSchema,
              attendanceStatus: z.enum(['present', 'absent']),
              expectedAttendanceRevision: AggregateRevisionSchema.optional(),
            })
            .strict()
        )
        .min(1),
      reasonExplanation: z.string().trim().min(1).max(2_000),
    })
    .strict()
    .superRefine((intent, context) => {
      const seen = new Set<string>();
      intent.attendance.forEach((entry, index) => {
        if (seen.has(entry.participantId)) {
          context.addIssue({
            code: 'custom',
            path: ['attendance', index, 'participantId'],
            message: 'duplicate participantId',
          });
        }
        seen.add(entry.participantId);
      });
    }),
  record_course_day_attendance: z
    .object({
      courseEnrollmentId: CourseEnrollmentIdSchema,
      courseDayId: CourseDayIdSchema,
      attendanceStatus: AttendanceStatusSchema,
      expectedAttendanceRevision: AggregateRevisionSchema.optional(),
      expectedEnrollmentRevision: AggregateRevisionSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
  complete_booking: bookingTargetIntent,
  record_booking_no_show: bookingTargetIntent,
  create_instructor_review: z
    .object({
      bookingId: BookingIdSchema,
      rating: InstructorReviewRatingSchema,
      comment: z.preprocess(
        (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
        InstructorReviewCommentSchema.optional()
      ),
    })
    .strict(),
  manage_participant_level: z
    .object({ participantId: ParticipantIdSchema, operation: LevelOperationSchema })
    .strict(),
  update_participant_progress: z
    .object({
      participantId: ParticipantIdSchema,
      level: ParticipantProgressLevelSchema,
      skillScores: ParticipantProgressSkillScoresSchema,
      skillComments: ParticipantProgressSkillCommentsSchema,
      correctionReason: z.string().trim().min(1).max(2000).optional(),
    })
    .strict(),
  record_participant_achievements: RecordParticipantAchievementsIntentSchema,
  save_participant_lesson_feedback: z
    .object({
      participantId: ParticipantIdSchema,
      lessonBookingId: BookingIdSchema,
      items: SaveParticipantLessonFeedbackItemsInputSchema,
    })
    .strict(),
  set_participant_lesson_feedback_item_completion: z
    .object({
      participantId: ParticipantIdSchema,
      lessonBookingId: BookingIdSchema,
      itemId: ParticipantLessonFeedbackItemIdSchema,
      completed: z.boolean(),
    })
    .strict(),
  create_course_enrollments: z
    .object({
      guestComment: GuestCourseCommentSchema.optional(),
      guestParticipantProof: guestParticipantProofIntent.optional(),
      courseId: CourseIdSchema,
      participantIds: z.array(ParticipantIdSchema).min(1).max(8),
      enrollmentIds: z.array(CourseEnrollmentIdSchema).min(1).max(8).optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      if (
        intent.enrollmentIds !== undefined &&
        intent.enrollmentIds.length !== intent.participantIds.length
      ) {
        context.addIssue({
          code: 'custom',
          path: ['enrollmentIds'],
          message: 'enrollmentIds length must match participantIds length',
        });
      }
    }),
  transfer_course_enrollment: z
    .object({
      courseEnrollmentId: CourseEnrollmentIdSchema,
      targetCourseId: CourseIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict(),
  withdraw_course_enrollment: courseEnrollmentTargetIntent,
  request_course_enrollment_cancellation: courseEnrollmentTargetIntent,
  resolve_course_enrollment_cancellation: z
    .object({
      courseEnrollmentId: CourseEnrollmentIdSchema,
      decision: z.enum(['approve', 'reject', 'direct_cancel']),
      refundAmount: KztMinorUnitsSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
      manualExternalReference: z.string().trim().min(1).max(128).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      if (intent.decision === 'reject') {
        if (intent.refundAmount !== undefined) {
          context.addIssue({
            code: 'custom',
            path: ['refundAmount'],
            message: 'refundAmount is not allowed when rejecting cancellation',
          });
        }
        return;
      }

      if (intent.refundAmount === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['refundAmount'],
          message: 'refundAmount is required for approve and direct_cancel',
        });
      }
    }),
  create_booking_proposal: z.preprocess(
    coerceBookingProposalPartyInput,
    z
      .object({
        bookingProposalId: BookingProposalIdSchema,
        instructorId: InstructorIdSchema,
        participantIds: z.array(ParticipantIdSchema).min(1),
      })
      .strict()
      .superRefine((intent, context) => {
        if (duplicateParticipantIndexes(intent.participantIds).length > 0) {
          context.addIssue({
            code: 'custom',
            path: ['participantIds'],
            message: 'Duplicate Participant identity',
          });
        }
      })
  ),
  accept_booking_proposal: bookingProposalTargetIntent,
  cancel_booking_proposal: bookingProposalTargetIntent,
  expire_booking_proposal: bookingProposalTargetIntent,
  create_booking_change_request: z
    .object({
      bookingChangeRequestId: BookingChangeRequestIdSchema,
      bookingId: BookingIdSchema,
      reason: z.string().trim().min(1).max(2_000),
    })
    .strict(),
  withdraw_booking_change_request: bookingChangeRequestTargetIntent,
  resolve_booking_change_request: z
    .object({
      bookingChangeRequestId: BookingChangeRequestIdSchema,
      resolution: z.enum(['rescheduled', 'booking_cancelled', 'no_change']),
      refundAmount: KztMinorUnitsSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      if (intent.resolution === 'booking_cancelled' && intent.refundAmount === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['refundAmount'],
          message: 'refundAmount is required when cancelling the booking',
        });
      }
      if (intent.resolution === 'booking_cancelled') {
        const explanation = intent.reasonExplanation?.trim();
        if (!explanation) {
          context.addIssue({
            code: 'custom',
            path: ['reasonExplanation'],
            message: 'reasonExplanation is required when cancelling the booking',
          });
        }
      }
      if (intent.resolution === 'rescheduled') {
        const explanation = intent.reasonExplanation?.trim();
        if (!explanation) {
          context.addIssue({
            code: 'custom',
            path: ['reasonExplanation'],
            message: 'reasonExplanation is required when rescheduling the booking',
          });
        }
      }
    }),
  expire_guest_reservation: z
    .object({
      bookingId: BookingIdSchema.optional(),
      courseEnrollmentId: CourseEnrollmentIdSchema.optional(),
    })
    .strict()
    .superRefine((intent, context) => {
      const hasBooking = intent.bookingId !== undefined;
      const hasEnrollment = intent.courseEnrollmentId !== undefined;
      if (hasBooking === hasEnrollment) {
        context.addIssue({
          code: 'custom',
          path: ['bookingId'],
          message: 'Exactly one of bookingId or courseEnrollmentId is required',
        });
      }
    }),
  enforce_payment_start_gate: z
    .object({
      subjectKind: z.enum(['booking', 'course_enrollment']),
      subjectId: z.string().min(1).max(128),
    })
    .strict(),
  resolve_attendance_outcome: z
    .object({
      subjectKind: z.enum(['booking', 'course_enrollment']),
      subjectId: z.string().min(1).max(128),
    })
    .strict(),
  provision_self_participant: z.object({}).strict(),
  create_participant: z
    .object({
      participantId: ParticipantIdSchema,
      displayName: z.string().trim().min(1).max(200),
      age: participantAgeIntent,
      skillLevel: z.string().trim().min(1).max(64),
      discipline: z.enum(['ski', 'snowboard']),
      instructorComment: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
  update_participant_profile: participantProfilePatchIntent,
  complete_guest_participant_profile: z.union([
    z
      .object({
        courseEnrollmentId: CourseEnrollmentIdSchema,
        guestParticipantProof: guestParticipantProofIntent.optional(),
        ageYears: z.number().finite().int().min(0).max(125),
        skillLevel: z.string().trim().min(1).max(64),
      })
      .strict(),
    z
      .object({
        bookingId: BookingIdSchema,
        ageYears: z.number().finite().int().min(0).max(125),
        skillLevel: z.string().trim().min(1).max(64),
      })
      .strict(),
  ]),
  assign_participant_management: z
    .object({
      participantManagementId: ParticipantManagementIdSchema,
      participantId: ParticipantIdSchema,
      authority: z.enum(['self', 'parent_guardian']),
    })
    .strict(),
  revoke_participant_management: z
    .object({
      participantManagementId: ParticipantManagementIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict(),
  create_instructor_relationship: z
    .object({
      instructorRelationshipId: InstructorRelationshipIdSchema,
      instructorId: InstructorIdSchema,
      participantId: ParticipantIdSchema,
      basis: instructorRelationshipBasisIntent,
    })
    .strict(),
  revoke_instructor_relationship: z
    .object({
      instructorRelationshipId: InstructorRelationshipIdSchema,
    })
    .strict(),
  block_participant: z
    .object({
      participantBlockId: ParticipantBlockIdSchema,
      participantId: ParticipantIdSchema,
      instructorId: InstructorIdSchema,
      reason: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  unblock_participant: z
    .object({
      participantBlockId: ParticipantBlockIdSchema,
    })
    .strict(),
  record_provider_payment_event: recordProviderPaymentEventIntent,
  pay_service_from_wallet_as_administrator: z.discriminatedUnion('subjectKind', [
    z
      .object({
        subjectKind: z.literal('booking'),
        bookingId: BookingIdSchema,
      })
      .strict(),
    z
      .object({
        subjectKind: z.literal('course_enrollment'),
        enrollmentId: CourseEnrollmentIdSchema,
      })
      .strict(),
  ]),
  record_manual_wallet_funding: recordManualWalletFundingIntent,
  create_kaspi_payment_request: KaspiCreateRequestIntentSchema,
  claim_kaspi_payment: KaspiClaimRequestIntentSchema,
  review_kaspi_payment: KaspiReviewRequestIntentSchema,
  set_kaspi_payment_enabled: z.object({ enabled: z.boolean() }).strict(),
  save_kaspi_configuration: SaveKaspiConfigurationIntentSchema,
  grant_starter_credit: z.object({}).strict(),
  adjust_service_price: adjustServicePriceIntent,
  record_financial_correction: recordFinancialCorrectionIntent,
  record_audit_correction: recordAuditCorrectionIntent,
  create_course_day: z
    .object({
      courseDayId: CourseDayIdSchema,
      courseId: CourseIdSchema,
      instructorId: InstructorIdSchema,
    })
    .strict(),
  provision_canonical_course: z
    .object({
      manifest: CourseProvisioningManifestSchema,
    })
    .strict(),
  apply_canonical_course_provisioning_manifest: z
    .object({
      manifest: CourseProvisioningManifestSchema,
      dryRun: z.boolean(),
    })
    .strict(),
  change_course_title: z
    .object({
      courseId: CourseIdSchema,
      title: z.string().trim().min(1).max(200),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  change_course_price: z
    .object({
      courseId: CourseIdSchema,
      price: KztMinorUnitsSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  change_course_capacity: z
    .object({
      courseId: CourseIdSchema,
      totalSeats: z.number().finite().int().min(1).max(64),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  archive_course: z
    .object({
      courseId: CourseIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  reactivate_course: z
    .object({
      courseId: CourseIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  add_course_roster_instructor: z
    .object({
      courseId: CourseIdSchema,
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  remove_course_roster_instructor: z
    .object({
      courseId: CourseIdSchema,
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  reschedule_course_day: z
    .object({
      courseId: CourseIdSchema,
      courseDayId: CourseDayIdSchema,
      expectedCourseDayRevision: AggregateRevisionSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  remove_course_day: z
    .object({
      courseId: CourseIdSchema,
      courseDayId: CourseDayIdSchema,
      expectedCourseDayRevision: AggregateRevisionSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  update_course_catalog_content: z
    .object({
      courseId: CourseIdSchema,
      content: CourseCatalogContentInputSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  create_administrative_availability_block: z
    .object({
      blockId: AdministrativeAvailabilityBlockIdSchema,
      instructorId: InstructorIdSchema,
      kind: AdministrativeAvailabilityBlockKindSchema,
      notes: z.string().trim().max(1_000).optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  reschedule_administrative_availability_block: z
    .object({
      blockId: AdministrativeAvailabilityBlockIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  release_administrative_availability_block: z
    .object({
      blockId: AdministrativeAvailabilityBlockIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  reassign_course_day_instructor: z
    .object({
      courseId: CourseIdSchema,
      courseDayId: CourseDayIdSchema,
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000).optional(),
    })
    .strict(),
  reconcile_course_enrollment: courseEnrollmentTargetIntent,
  link_guest_course_enrollment_to_account: z
    .object({
      enrollmentId: CourseEnrollmentIdSchema,
      guestLinkCredential: z
        .object({
          nonce: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
          signature: z.string().regex(/^[0-9a-fA-F]{64}$/),
        })
        .strict(),
      participantTarget: linkGuestCourseEnrollmentParticipantTargetIntent,
    })
    .strict(),
  link_guest_course_enrollment_to_account_as_administrator: z
    .object({
      enrollmentId: CourseEnrollmentIdSchema,
      targetAccountId: AccountIdSchema,
      targetParticipantId: ParticipantIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  disable_account: z
    .object({
      accountId: AccountIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  enable_account: z
    .object({
      accountId: AccountIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  archive_participant: z
    .object({
      participantId: ParticipantIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  reactivate_participant: z
    .object({
      participantId: ParticipantIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  assign_participant_management_as_administrator: z
    .object({
      participantManagementId: ParticipantManagementIdSchema,
      participantId: ParticipantIdSchema,
      accountId: AccountIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  create_managed_dependent_participant: z
    .object({
      participantId: ParticipantIdSchema,
      participantManagementId: ParticipantManagementIdSchema,
      accountId: AccountIdSchema,
      displayName: z.string().trim().min(1).max(200),
      age: participantAgeIntent,
      skillLevel: z.string().trim().min(1).max(64),
      discipline: z.enum(['ski', 'snowboard']),
      instructorComment: z.string().trim().min(1).max(2_000).optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  provision_self_participant_for_account: z
    .object({
      accountId: AccountIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  change_account_role: z
    .object({
      accountId: AccountIdSchema,
      role: z.enum(['user', 'admin']),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  update_lesson_levels: LessonLevelsPayloadSchema.safeExtend({
    reasonExplanation: z.string().trim().min(1).max(1_000),
  }),
  update_lesson_pricing_settings: z
    .object({
      additionalParticipantSurchargePerHourKzt: KztMinorUnitsSchema,
      maxParticipantsPerLesson: MaxParticipantsPerLessonSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  set_email_delivery_enabled: z
    .object({
      enabled: z.boolean(),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  update_account_contact_as_administrator: z
    .object({
      accountId: AccountIdSchema,
      displayName: z.string().trim().min(1).max(200),
      phoneNumber: z.string().trim().max(32).optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  update_own_account_contact: z
    .object({
      phoneNumber: z.string().trim().max(32).optional(),
      /** Published contact of the linked instructor. Independent of `phoneNumber`. */
      publicPhoneNumber: PublicInstructorPhoneSchema.optional(),
    })
    .strict()
    .refine(
      (intent) => intent.phoneNumber !== undefined || intent.publicPhoneNumber !== undefined,
      { message: 'At least one contact field must be provided' }
    ),
  create_instructor_catalog_entry: z
    .object({
      instructorId: InstructorIdSchema,
      accountId: AccountIdSchema.optional(),
      name: z.string().trim().min(1).max(200),
      specialty: z.enum(['ski', 'snowboard', 'both']).optional(),
      languages: instructorSpokenLanguagesSchema(16, 32).optional(),
      experienceYears: z.number().finite().int().min(0).max(80).optional(),
      bio: InstructorBioTextSchema.optional(),
      bioRu: InstructorBioTextSchema.optional(),
      bioEn: InstructorBioTextSchema.optional(),
      avatarUrl: z.string().trim().min(1).max(2_000).optional(),
      pricePerHourKZT: z.number().finite().int().positive(),
      phoneNumber: z.string().trim().max(32).optional(),
      publicPhoneNumber: PublicInstructorPhoneSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  update_instructor_catalog_profile: z
    .object({
      instructorId: InstructorIdSchema,
      name: z.string().trim().min(1).max(200).optional(),
      specialty: z.enum(['ski', 'snowboard', 'both']).optional(),
      languages: instructorSpokenLanguagesSchema(16, 32).optional(),
      experienceYears: z.number().finite().int().min(0).max(80).optional(),
      bio: InstructorBioTextSchema.optional(),
      bioRu: InstructorBioTextSchema.optional(),
      bioEn: InstructorBioTextSchema.optional(),
      avatarUrl: z.string().trim().min(1).max(2_000).optional(),
      pricePerHourKZT: z.number().finite().int().positive().optional(),
      phoneNumber: z.string().trim().max(32).optional(),
      publicPhoneNumber: PublicInstructorPhoneSchema.optional(),
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict()
    .superRefine((intent, context) => {
      if (
        intent.name === undefined &&
        intent.specialty === undefined &&
        intent.languages === undefined &&
        intent.experienceYears === undefined &&
        intent.bio === undefined &&
        intent.bioRu === undefined &&
        intent.bioEn === undefined &&
        intent.avatarUrl === undefined &&
        intent.pricePerHourKZT === undefined &&
        intent.phoneNumber === undefined &&
        intent.publicPhoneNumber === undefined
      ) {
        context.addIssue({
          code: 'custom',
          path: [],
          message: 'At least one catalog profile field must be provided',
        });
      }
    }),
  deactivate_instructor_catalog: z
    .object({
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  reactivate_instructor_catalog: z
    .object({
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  link_account_instructor_catalog: z
    .object({
      accountId: AccountIdSchema,
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  unlink_account_instructor_catalog: z
    .object({
      accountId: AccountIdSchema,
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  delete_instructor_catalog_entry: z
    .object({
      instructorId: InstructorIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
  repair_participant_management_owner_guard: z
    .object({
      participantId: ParticipantIdSchema,
      reasonExplanation: z.string().trim().min(1).max(1_000),
    })
    .strict(),
} satisfies Record<CommandKind, z.ZodType>;

export type CommandIntentForKind<Kind extends CommandKind> = z.output<
  (typeof CommandIntentSchemaByKind)[Kind]
>;

export type CommandIntentMap = {
  [Kind in CommandKind]: CommandIntentForKind<Kind>;
};

export function parseCommandIntent<Kind extends CommandKind>(
  kind: Kind,
  input: unknown
): z.ZodSafeParseResult<CommandIntentForKind<Kind>> {
  return CommandIntentSchemaByKind[kind].safeParse(input) as z.ZodSafeParseResult<
    CommandIntentForKind<Kind>
  >;
}
