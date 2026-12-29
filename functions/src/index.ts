import './deploymentProvenanceBootstrap';
import { stagingHttpCanaryRuntime } from './stagingHttpCanaryRuntime';
import { defineSecret } from 'firebase-functions/params';
import {
  onCall as firebaseOnCall,
  onRequest,
  type CallableOptions,
  type CallableRequest,
  type HttpsOptions,
} from 'firebase-functions/v2/https';
import { traceCallable } from './observability/callableTrace';
import { markModulesLoaded } from './observability/moduleStartup';
import { withCachedPreflight } from './security/callablePreflight';
import { admitRequest, requestPrincipalKey } from './security/requestAdmission';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { OUTBOX_RECOVERY_INTERVAL_MINUTES } from '@ski-academy/shared-domain';
import { getAdminFirestore } from './adminFirestore';
import { chatMessagesRequestCost } from './chat/chatMessagesRequestCost';
import { GUEST_RESERVATION_ACTIVE_LIMITS } from './canonical/commands/guestReservationActorKey';
import { refuseRequestedTestSession } from './canonical/scope/retiredTestSessions';
import {
  PRIVATE_CLIENT_COLLECTIONS,
  PUBLIC_CLIENT_COLLECTIONS,
} from './security/clientCollections';
import type { PublicHomeEventSource } from './canonical/publicHome/publicHomePublisher';

/**
 * Every Function starts from this file, so it loads only what all of them need and imports the
 * code of a handler where that handler runs. Each container loads
 * its own handler during startup, so a broken handler fails the release and not a request.
 */
let ownModule: Promise<unknown> = Promise.resolve();
function loadAtStartup(functionName: string, load: () => Promise<unknown>): void {
  if (process.env.FUNCTION_TARGET === functionName) ownModule = Promise.all([ownModule, load()]);
}

/** Code of the named triggers and schedulers. */
function backgroundModule<TModule>(
  functionNames: readonly string[],
  load: () => Promise<TModule>
): () => Promise<TModule> {
  functionNames.forEach((name) => loadAtStartup(name, load));
  return load;
}

type HttpHandler = Parameters<typeof onRequest>[0];
function onHttp(name: string, options: HttpsOptions, load: () => Promise<HttpHandler>) {
  loadAtStartup(name, load);
  return onRequest(options, async (request, response) => (await load())(request, response));
}

export const optimizeImage = onHttp(
  'optimizeImage',
  {
    ...stagingHttpCanaryRuntime,
    region: 'us-central1',
    memory: '512MiB',
    timeoutSeconds: 60,
    concurrency: 4,
    maxInstances: 10,
    cors: true,
  },
  async () => (await import('./images/optimizeImageHttp')).handleOptimizeImage
);
export const bookingChatMedia = onHttp(
  'bookingChatMedia',
  {
    ...stagingHttpCanaryRuntime,
    region: 'us-central1',
    memory: '512MiB',
    concurrency: 1,
    timeoutSeconds: 120,
    maxInstances: 10,
    cors: true,
  },
  async () => (await import('./chat/chatMediaHttp')).handleBookingChatMedia
);
export const protectedImages = onHttp(
  'protectedImages',
  {
    ...stagingHttpCanaryRuntime,
    region: 'us-central1',
    cors: true,
    timeoutSeconds: 60,
    maxInstances: 10,
  },
  async () => (await import('./security/protectedImagesHttp')).handleProtectedImages
);
export const chatMessagesStream = onHttp(
  'chatMessagesStream',
  {
    region: 'us-central1',
    cors: true,
    timeoutSeconds: 120,
    // 26 open streams took up to 95 % of 256 MiB; one instance accepts 40 (CA-PERF-05).
    memory: '512MiB',
    maxInstances: 20,
    concurrency: 40,
    ...stagingHttpCanaryRuntime,
  },
  async () => (await import('./chat/chatMessagesStream')).handleChatMessagesStream
);

const guestActionTokenSecret = defineSecret('GUEST_ACTION_TOKEN_SECRET');

/** Browser callables need public Cloud Run invoker; auth is enforced inside the handler. */
const PLATFORM_DEFAULT_CALLABLE_OPTIONS = { region: 'us-central1', invoker: 'public' as const };
const CANONICAL_CALLABLE_OPTIONS = {
  ...PLATFORM_DEFAULT_CALLABLE_OPTIONS,
  ...stagingHttpCanaryRuntime,
  // Preserve the production cap explicitly; an unspecified SDK option is reset
  // to the platform default by Firebase CLI, rather than kept at 20.
  maxInstances: 20,
  enforceAppCheck: false, // Observe staging metrics before a separately approved enforcement rollout.
  secrets: [guestActionTokenSecret],
};

export const queryKaspiPayments = onCall(
  'queryKaspiPayments',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryKaspiPaymentsCallable'),
  ({ createQueryKaspiPaymentsHandler }, request) =>
    createQueryKaspiPaymentsHandler(getAdminFirestore())(request)
);

/** Admission runs before parsing/expensive reads, including failed requests.
 * UID quota avoids imposing a shared-IP quota on signed-in families. Public
 * traffic has a generous network allowance; reservation admission stays 3/2.
 * Scope counters by endpoint so independent reads do not contend on one doc. */
function onCall<M, T = CallableRequest['data'], R = unknown>(
  endpoint: string,
  options: CallableOptions & { guestAttempts?: boolean; cost?: (data: unknown) => number },
  load: () => Promise<M>,
  handler: (module: M, request: CallableRequest<T>) => Promise<R>
) {
  loadAtStartup(endpoint, load);
  const { guestAttempts, cost, ...firebaseOptions } = options;
  const callable = firebaseOnCall(firebaseOptions, (request: CallableRequest<T>) =>
    traceCallable(endpoint, request.data, async (trace) => {
      refuseRequestedTestSession(endpoint, request);
      const secret = guestActionTokenSecret.value();
      const principal = requestPrincipalKey(request, secret);
      await trace.admission((onAttempt) =>
        admitRequest(
          getAdminFirestore(),
          `callable_${endpoint}_${principal}`,
          request.auth ? 120 : 300,
          undefined,
          onAttempt,
          cost?.(request.data)
        )
      );
      if (guestAttempts) {
        // Guest actors cannot escape their network limit by rotating Auth accounts.
        const network = requestPrincipalKey({ ...request, auth: undefined }, secret);
        await trace.admission((onAttempt) =>
          admitRequest(getAdminFirestore(), `guest_attempt_${network}`, 30, undefined, onAttempt)
        );
      }
      return trace.handler(async () => handler(await load(), request));
    })
  );
  return withCachedPreflight(callable);
}

const GUEST_SECRET_CALLABLE_OPTIONS = {
  ...CANONICAL_CALLABLE_OPTIONS,
  secrets: [guestActionTokenSecret],
};

export const queryScopedClientDocuments = onCall(
  'queryScopedClientDocuments',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./security/scopedClientReads'),
  ({ createQueryScopedClientDocuments }, request) =>
    createQueryScopedClientDocuments(getAdminFirestore(), guestActionTokenSecret.value())(request)
);
export const queryChatMessages = onCall(
  'queryChatMessages',
  { ...CANONICAL_CALLABLE_OPTIONS, cost: chatMessagesRequestCost },
  () => import('./chat/chatMessagesRead'),
  ({ createQueryChatMessages }, request) => createQueryChatMessages(getAdminFirestore())(request)
);
export const mutateChatMessage = onCall(
  'mutateChatMessage',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./chat/chatMessagesWrite'),
  ({ createMutateChatMessage }, request) => createMutateChatMessage(getAdminFirestore())(request)
);

const loadScopedClientReads = backgroundModule(
  [
    'syncClientInstructorSignal',
    'syncClientCourseSignal',
    'syncClientCourseContentSignal',
    'syncClientUserSignal',
    'syncClientNotificationSignal',
    'syncClientActivitySignal',
  ],
  () => import('./security/scopedClientReads')
);
const loadPublicHomeEvents = backgroundModule(
  [
    'syncClientInstructorSignal',
    'syncClientCourseSignal',
    'syncClientCourseContentSignal',
    'syncPublicHomeInstructorRating',
    'scheduledReconcilePublicHome',
  ],
  () => import('./canonical/publicHome/publicHomeEvents')
);
const loadOutboxDelivery = backgroundModule(
  ['deliverDomainOutboxOnCreate', 'scheduledDeliverDomainOutbox'],
  () => import('./canonical/auditOutbox/firestoreOutboxDeliveryStore')
);
const loadNotificationPurge = backgroundModule(
  ['scheduledPurgeExpiredNotifications'],
  () => import('./purgeExpiredNotifications')
);
const loadOutboxRetention = backgroundModule(
  ['scheduledPurgeExpiredNotifications'],
  () => import('./canonical/auditOutbox/outboxRetention')
);
const loadGuestConfirmationScheduler = backgroundModule(
  ['scheduledReconcileGuestConfirmationMismatches'],
  () => import('./canonical/guestConfirmation/guestConfirmationScheduler')
);
const loadLessonRevenueProjection = backgroundModule(
  ['syncInstructorLessonRevenueBooking', 'syncInstructorLessonRevenuePayment'],
  () => import('./canonical/readModels/instructorLessonRevenueProjection')
);
const loadGuestConfirmationWork = backgroundModule(
  [
    'syncGuestBookingConfirmationWork',
    'syncGuestEnrollmentConfirmationWork',
    'syncGuestPaymentConfirmationWork',
  ],
  () => import('./canonical/guestConfirmation/guestConfirmationWork')
);
const loadLessonReservationSweep = backgroundModule(
  ['scheduledExpireGuestLessonReservations'],
  () => import('./canonical/bookings/guestLessonReservationExpirySweep')
);
const loadCourseReservationSweep = backgroundModule(
  ['scheduledExpireGuestCourseReservations'],
  () => import('./canonical/courses/guestCourseReservationExpirySweep')
);
const loadLessonOutcomeSweep = backgroundModule(
  ['scheduledResolveLessonBookingAttendanceOutcomes'],
  () => import('./canonical/bookings/bookingAttendanceOutcomeSweep')
);
const loadEnrollmentOutcomeSweep = backgroundModule(
  ['scheduledResolveCourseEnrollmentOutcomes'],
  () => import('./canonical/courses/courseEnrollmentOutcomeSweep')
);
const loadLessonOutcomeWork = backgroundModule(
  ['syncLessonBookingAttendanceOutcomeWork'],
  () => import('./canonical/bookings/bookingAttendanceOutcomeWorkSync')
);
const loadEnrollmentOutcomeWork = backgroundModule(
  ['syncCourseEnrollmentOutcomeWork'],
  () => import('./canonical/courses/courseEnrollmentOutcomeWorkSync')
);

// Only an invalidation signal is projected; document/identity authority stays in
// the existing collections and is rechecked by queryScopedClientDocuments.
// The public home rebuild runs strictly after the signal: its failure retries the
// event with the same id and can never lose or reorder an invalidation.
const clientSignal = (collection: string, publicHomeSource?: PublicHomeEventSource) =>
  onDocumentWritten(
    {
      ...stagingHttpCanaryRuntime,
      document: `${collection}/{id}`,
      region: 'us-central1',
      maxInstances: 10,
      memory: '256MiB',
      cpu: 1,
      retry: true,
    },
    async (event) => {
      const { invalidateScopedClientDocuments } = await loadScopedClientReads();
      await invalidateScopedClientDocuments(
        getAdminFirestore(),
        collection,
        event.data?.before.data(),
        event.data?.after.data(),
        event.id
      );
      if (publicHomeSource) {
        const { handlePublicHomeSourceEvent } = await loadPublicHomeEvents();
        await handlePublicHomeSourceEvent(getAdminFirestore(), publicHomeSource, event);
      }
    }
  );
export const syncClientInstructorSignal = clientSignal(PUBLIC_CLIENT_COLLECTIONS[0], 'instructors');
export const syncClientCourseSignal = clientSignal(PUBLIC_CLIENT_COLLECTIONS[1], 'courses');
export const syncClientCourseContentSignal = clientSignal(
  PUBLIC_CLIENT_COLLECTIONS[2],
  'course_catalog_content'
);
export const syncClientUserSignal = clientSignal(PRIVATE_CLIENT_COLLECTIONS[0]);
export const syncClientNotificationSignal = clientSignal(PRIVATE_CLIENT_COLLECTIONS[2]);
export const syncClientActivitySignal = clientSignal(PRIVATE_CLIENT_COLLECTIONS[3]);

/** Ratings have no client signal of their own, so the public home needs this trigger. */
export const syncPublicHomeInstructorRating = onDocumentWritten(
  {
    ...stagingHttpCanaryRuntime,
    document: 'instructor_rating_summaries/{id}',
    region: 'us-central1',
    maxInstances: 10,
    memory: '256MiB',
    cpu: 1,
    retry: true,
  },
  async (event) => {
    const { handlePublicHomeSourceEvent } = await loadPublicHomeEvents();
    await handlePublicHomeSourceEvent(getAdminFirestore(), 'instructor_rating_summaries', event);
  }
);

/** Repairs lost events, direct edits of subcollections and restored data. */
export const scheduledReconcilePublicHome = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 30 minutes',
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { reconcilePublicHome } = await loadPublicHomeEvents();
    await reconcilePublicHome(getAdminFirestore());
  }
);

export const claimGuestProfile = onCall(
  'claimGuestProfile',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./security/claimGuestProfile'),
  ({ createClaimGuestProfileHandler }, request) =>
    createClaimGuestProfileHandler(getAdminFirestore())(request)
);

export const reportClientErrors = onCall(
  'reportClientErrors',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./security/reportClientErrors'),
  ({ createReportClientErrorsHandler }, request) =>
    createReportClientErrorsHandler(getAdminFirestore(), guestActionTokenSecret.value())(request)
);

export const deleteErrorLog = onCall(
  'deleteErrorLog',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./security/manageErrorLogs'),
  ({ createDeleteErrorLogHandler }, request) =>
    createDeleteErrorLogHandler(getAdminFirestore())(request)
);

export const clearErrorLogs = onCall(
  'clearErrorLogs',
  { ...CANONICAL_CALLABLE_OPTIONS, timeoutSeconds: 120 },
  () => import('./security/manageErrorLogs'),
  ({ createClearErrorLogsHandler }, request) =>
    createClearErrorLogsHandler(getAdminFirestore(), guestActionTokenSecret.value())(request)
);

export const revokeOwnAdministratorSessions = onCall(
  'revokeOwnAdministratorSessions',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./security/administratorSession'),
  ({ createRevokeOwnAdministratorSessionsHandler }, request) =>
    createRevokeOwnAdministratorSessionsHandler(getAdminFirestore())(request)
);

export const executeCanonicalCommand = onCall(
  'executeCanonicalCommand',
  GUEST_SECRET_CALLABLE_OPTIONS,
  () => import('./canonical/commands/executeCanonicalCommandCallable'),
  ({ createExecuteCanonicalCommandHandler }, request) =>
    createExecuteCanonicalCommandHandler(getAdminFirestore())(request)
);

export const executeGuestCanonicalCommand = onCall(
  'executeGuestCanonicalCommand',
  { ...GUEST_SECRET_CALLABLE_OPTIONS, guestAttempts: true },
  () => import('./canonical/commands/executeGuestCanonicalCommandCallable'),
  ({ createExecuteGuestCanonicalCommandHandler }, request) =>
    createExecuteGuestCanonicalCommandHandler(
      getAdminFirestore(),
      GUEST_RESERVATION_ACTIVE_LIMITS
    )(request)
);

export const queryLessonBookingReadModels = onCall(
  'queryLessonBookingReadModels',
  GUEST_SECRET_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryLessonBookingReadModelsCallable'),
  ({ createQueryLessonBookingReadModelsHandler }, request) =>
    createQueryLessonBookingReadModelsHandler(getAdminFirestore())(request)
);

export const queryManagedParticipantPickerReadModels = onCall(
  'queryManagedParticipantPickerReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryManagedParticipantPickerReadModelsCallable'),
  ({ createQueryManagedParticipantPickerReadModelsHandler }, request) =>
    createQueryManagedParticipantPickerReadModelsHandler(getAdminFirestore())(request)
);

export const queryBookingProposalReadModels = onCall(
  'queryBookingProposalReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryBookingProposalReadModelsCallable'),
  ({ createQueryBookingProposalReadModelsHandler }, request) =>
    createQueryBookingProposalReadModelsHandler(getAdminFirestore())(request)
);

export const queryBookingChangeRequestReadModels = onCall(
  'queryBookingChangeRequestReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryBookingChangeRequestReadModelsCallable'),
  ({ createQueryBookingChangeRequestReadModelsHandler }, request) =>
    createQueryBookingChangeRequestReadModelsHandler(getAdminFirestore())(request)
);

export const queryParticipantInstructorAccessReadModels = onCall(
  'queryParticipantInstructorAccessReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryParticipantInstructorAccessReadModelsCallable'),
  ({ createQueryParticipantInstructorAccessReadModelsHandler }, request) =>
    createQueryParticipantInstructorAccessReadModelsHandler(getAdminFirestore())(request)
);

export const queryCourseEnrollmentReadModels = onCall(
  'queryCourseEnrollmentReadModels',
  GUEST_SECRET_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryCourseEnrollmentReadModelsCallable'),
  ({ createQueryCourseEnrollmentReadModelsHandler }, request) =>
    createQueryCourseEnrollmentReadModelsHandler(getAdminFirestore())(request)
);

export const queryCourseCatalogReadModels = onCall(
  'queryCourseCatalogReadModels',
  GUEST_SECRET_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryCourseCatalogReadModelsCallable'),
  ({ createQueryCourseCatalogReadModelsHandler }, request) =>
    createQueryCourseCatalogReadModelsHandler(
      getAdminFirestore(),
      guestActionTokenSecret.value()
    )(request)
);

export const queryCourseAttendanceReadModels = onCall(
  'queryCourseAttendanceReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryCourseAttendanceReadModelsCallable'),
  ({ createQueryCourseAttendanceReadModelsHandler }, request) =>
    createQueryCourseAttendanceReadModelsHandler(getAdminFirestore())(request)
);

export const queryInstructorCourseAssignmentReadModels = onCall(
  'queryInstructorCourseAssignmentReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryInstructorCourseAssignmentReadModelsCallable'),
  ({ createQueryInstructorCourseAssignmentReadModelsHandler }, request) =>
    createQueryInstructorCourseAssignmentReadModelsHandler(getAdminFirestore())(request)
);

export const queryAdminIssueReadModels = onCall(
  'queryAdminIssueReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAdminIssueReadModelsCallable'),
  ({ createQueryAdminIssueReadModelsHandler }, request) =>
    createQueryAdminIssueReadModelsHandler(getAdminFirestore())(request)
);

export const queryAdminFinanceReadModels = onCall(
  'queryAdminFinanceReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAdminFinanceReadModelsCallable'),
  ({ createQueryAdminFinanceReadModelsHandler }, request) =>
    createQueryAdminFinanceReadModelsHandler(getAdminFirestore())(request)
);

export const queryAccountWalletHistory = onCall(
  'queryAccountWalletHistory',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAccountWalletHistoryCallable'),
  ({ createQueryAccountWalletHistoryHandler }, request) =>
    createQueryAccountWalletHistoryHandler(getAdminFirestore())(request)
);

export const resolveInstructorLessonRevenue = onCall(
  'resolveInstructorLessonRevenue',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/resolveInstructorLessonRevenueCallable'),
  ({ createResolveInstructorLessonRevenueHandler }, request) =>
    createResolveInstructorLessonRevenueHandler(getAdminFirestore())(request)
);

export const queryAdminCourseReadModels = onCall(
  'queryAdminCourseReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAdminCourseReadModelsCallable'),
  ({ createQueryAdminCourseReadModelsHandler }, request) =>
    createQueryAdminCourseReadModelsHandler(getAdminFirestore())(request)
);

export const queryAdminCourseEnrollmentReadModels = onCall(
  'queryAdminCourseEnrollmentReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAdminCourseEnrollmentReadModelsCallable'),
  ({ createQueryAdminCourseEnrollmentReadModelsHandler }, request) =>
    createQueryAdminCourseEnrollmentReadModelsHandler(getAdminFirestore())(request)
);

export const queryAdminIdentityReadModels = onCall(
  'queryAdminIdentityReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAdminIdentityReadModelsCallable'),
  ({ createQueryAdminIdentityReadModelsHandler }, request) =>
    createQueryAdminIdentityReadModelsHandler(getAdminFirestore())(request)
);

export const queryAdminPlannerReadModels = onCall(
  'queryAdminPlannerReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryAdminPlannerReadModelsCallable'),
  ({ createQueryAdminPlannerReadModelsHandler }, request) =>
    createQueryAdminPlannerReadModelsHandler(getAdminFirestore())(request)
);

export const queryInstructorOccupancyReadModels = onCall(
  'queryInstructorOccupancyReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryInstructorOccupancyReadModelsCallable'),
  ({ createQueryInstructorOccupancyReadModelsHandler }, request) =>
    createQueryInstructorOccupancyReadModelsHandler(getAdminFirestore())(request)
);

export const queryParticipantOccupancyReadModels = onCall(
  'queryParticipantOccupancyReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryParticipantOccupancyReadModelsCallable'),
  ({ createQueryParticipantOccupancyReadModelsHandler }, request) =>
    createQueryParticipantOccupancyReadModelsHandler(getAdminFirestore())(request)
);

export const queryBookingInstructorCatalogueReadModels = onCall(
  'queryBookingInstructorCatalogueReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryBookingInstructorCatalogueReadModelsCallable'),
  ({ createQueryBookingInstructorCatalogueReadModelsHandler }, request) =>
    createQueryBookingInstructorCatalogueReadModelsHandler(getAdminFirestore())(request)
);

export const queryLessonPricingSettingsReadModel = onCall(
  'queryLessonPricingSettingsReadModel',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryLessonPricingSettingsReadModelCallable'),
  ({ createQueryLessonPricingSettingsReadModelHandler }, request) =>
    createQueryLessonPricingSettingsReadModelHandler(getAdminFirestore())(request)
);

export const queryEmailDeliverySettingsReadModel = onCall(
  'queryEmailDeliverySettingsReadModel',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryEmailDeliverySettingsReadModelCallable'),
  ({ createQueryEmailDeliverySettingsReadModelHandler }, request) =>
    createQueryEmailDeliverySettingsReadModelHandler(getAdminFirestore())(request)
);

export const queryOutboxDeadLetterReadModel = onCall(
  'queryOutboxDeadLetterReadModel',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryOutboxDeadLetterReadModelCallable'),
  ({ createQueryOutboxDeadLetterReadModelHandler }, request) =>
    createQueryOutboxDeadLetterReadModelHandler(getAdminFirestore())(request)
);

export const queryInstructorReviewReadModels = onCall(
  'queryInstructorReviewReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryInstructorReviewReadModelsCallable'),
  ({ createQueryInstructorReviewReadModelsHandler }, request) =>
    createQueryInstructorReviewReadModelsHandler(getAdminFirestore())(request)
);

export const queryParticipantProgressReadModels = onCall(
  'queryParticipantProgressReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryParticipantProgressReadModelsCallable'),
  ({ createQueryParticipantProgressReadModelsHandler }, request) =>
    createQueryParticipantProgressReadModelsHandler(getAdminFirestore())(request)
);

export const queryParticipantProgressHistoryReadModels = onCall(
  'queryParticipantProgressHistoryReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryParticipantProgressHistoryReadModelsCallable'),
  ({ createQueryParticipantProgressHistoryReadModelsHandler }, request) =>
    createQueryParticipantProgressHistoryReadModelsHandler(
      getAdminFirestore(),
      guestActionTokenSecret.value()
    )(request)
);

export const queryInstructorParticipantRecommendationHistoryReadModels = onCall(
  'queryInstructorParticipantRecommendationHistoryReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () =>
    import('./canonical/readModels/queryInstructorParticipantRecommendationHistoryReadModelsCallable'),
  ({ createQueryInstructorParticipantRecommendationHistoryReadModelsHandler }, request) =>
    createQueryInstructorParticipantRecommendationHistoryReadModelsHandler(
      getAdminFirestore(),
      guestActionTokenSecret.value()
    )(request)
);

export const queryParticipantAchievementsReadModels = onCall(
  'queryParticipantAchievementsReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryParticipantAchievementsReadModelsCallable'),
  ({ createQueryParticipantAchievementsReadModelsHandler }, request) =>
    createQueryParticipantAchievementsReadModelsHandler(getAdminFirestore())(request)
);

export const queryParticipantLessonFeedbackReadModels = onCall(
  'queryParticipantLessonFeedbackReadModels',
  CANONICAL_CALLABLE_OPTIONS,
  () => import('./canonical/readModels/queryParticipantLessonFeedbackReadModelsCallable'),
  ({ createQueryParticipantLessonFeedbackReadModelsHandler }, request) =>
    createQueryParticipantLessonFeedbackReadModelsHandler(getAdminFirestore(), () =>
      guestActionTokenSecret.value()
    )(request)
);

export const deliverDomainOutboxOnCreate = onDocumentCreated(
  {
    ...stagingHttpCanaryRuntime,
    document: 'domain_outbox/{outboxId}',
    region: 'us-central1',
    cpu: 1,
    memory: '256MiB',
    maxInstances: 10,
    retry: true,
  },
  async (event) => {
    const outboxId = event.params.outboxId;
    if (!outboxId) return;
    const { deliverCreatedDomainOutbox } = await loadOutboxDelivery();
    await deliverCreatedDomainOutbox(getAdminFirestore(), outboxId);
  }
);

export const scheduledDeliverDomainOutbox = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: `every ${OUTBOX_RECOVERY_INTERVAL_MINUTES} minutes`,
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { deliverDueDomainOutbox } = await loadOutboxDelivery();
    const result = await deliverDueDomainOutbox(getAdminFirestore());
    console.log(
      JSON.stringify({
        job: 'scheduledDeliverDomainOutbox',
        role: 'recovery',
        scanned: result.scanned,
        claimed: result.claimed,
        sent: result.sent,
        retryScheduled: result.retryScheduled,
        deadLetter: result.deadLetter,
        notConfigured: result.notConfigured,
        skipped: result.skipped,
        failed: result.failed,
      })
    );
  }
);

export const scheduledPurgeExpiredNotifications = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 24 hours',
    timeZone: 'Asia/Almaty',
    maxInstances: 20,
  },
  async () => {
    const firestore = getAdminFirestore();
    const { purgeExpiredNotifications } = await loadNotificationPurge();
    const deletedCount = await purgeExpiredNotifications(firestore);
    const { purgeTerminalDomainOutbox } = await loadOutboxRetention();
    const outbox = await purgeTerminalDomainOutbox(firestore);
    console.log(
      JSON.stringify({
        job: 'scheduledPurgeExpiredNotifications',
        notificationsDeleted: deletedCount,
        deliveredOutboxDeleted: outbox.deliveredDeleted,
        deadLetterOutboxDeleted: outbox.deadLetterDeleted,
      })
    );
  }
);

export const scheduledReconcileGuestConfirmationMismatches = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 5 minutes',
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { runScheduledGuestConfirmationReconciliation } = await loadGuestConfirmationScheduler();
    const result = await runScheduledGuestConfirmationReconciliation(getAdminFirestore());
    console.log(
      JSON.stringify({
        job: 'scheduledReconcileGuestConfirmationMismatches',
        ...result,
      })
    );
  }
);

const GUEST_RECONCILIATION_TRIGGER_OPTIONS = {
  ...stagingHttpCanaryRuntime,
  region: 'us-central1',
  cpu: 1,
  memory: '256MiB' as const,
  maxInstances: 10,
  retry: true,
};

export const syncInstructorLessonRevenueBooking = onDocumentWritten(
  { ...GUEST_RECONCILIATION_TRIGGER_OPTIONS, document: 'bookings/{bookingId}' },
  async (event) => {
    const { syncInstructorLessonRevenue } = await loadLessonRevenueProjection();
    await syncInstructorLessonRevenue(getAdminFirestore(), event.params.bookingId);
  }
);

export const syncInstructorLessonRevenuePayment = onDocumentWritten(
  { ...GUEST_RECONCILIATION_TRIGGER_OPTIONS, document: 'payments/{paymentId}' },
  async (event) => {
    const { syncInstructorLessonRevenuePayment } = await loadLessonRevenueProjection();
    await syncInstructorLessonRevenuePayment(
      getAdminFirestore(),
      event.data?.before.data(),
      event.data?.after.data()
    );
  }
);
export const syncGuestBookingConfirmationWork = onDocumentWritten(
  { ...GUEST_RECONCILIATION_TRIGGER_OPTIONS, document: 'bookings/{bookingId}' },
  async (event) => {
    const { syncGuestConfirmationWrite } = await loadGuestConfirmationWork();
    await syncGuestConfirmationWrite(
      getAdminFirestore(),
      'bookings',
      event.params.bookingId,
      event.data?.before.data(),
      event.data?.after.data()
    );
  }
);
export const syncGuestEnrollmentConfirmationWork = onDocumentWritten(
  { ...GUEST_RECONCILIATION_TRIGGER_OPTIONS, document: 'course_enrollments/{enrollmentId}' },
  async (event) => {
    const { syncGuestConfirmationWrite } = await loadGuestConfirmationWork();
    await syncGuestConfirmationWrite(
      getAdminFirestore(),
      'course_enrollments',
      event.params.enrollmentId,
      event.data?.before.data(),
      event.data?.after.data()
    );
  }
);
export const syncGuestPaymentConfirmationWork = onDocumentWritten(
  { ...GUEST_RECONCILIATION_TRIGGER_OPTIONS, document: 'payments/{paymentId}' },
  async (event) => {
    const { syncGuestConfirmationWrite } = await loadGuestConfirmationWork();
    await syncGuestConfirmationWrite(
      getAdminFirestore(),
      'payments',
      event.params.paymentId,
      event.data?.before.data(),
      event.data?.after.data()
    );
  }
);

export const scheduledExpireGuestLessonReservations = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 5 minutes',
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { sweepExpiredGuestLessonReservations } = await loadLessonReservationSweep();
    const result = await sweepExpiredGuestLessonReservations(getAdminFirestore());
    console.log(
      `Expired guest lesson reservations scanned ${result.scannedCandidates} candidate(s).`
    );
  }
);

export const scheduledExpireGuestCourseReservations = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 5 minutes',
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { sweepExpiredGuestCourseReservations } = await loadCourseReservationSweep();
    const result = await sweepExpiredGuestCourseReservations(getAdminFirestore());
    console.log(
      JSON.stringify({
        job: 'scheduledExpireGuestCourseReservations',
        scannedCandidates: result.scannedCandidates,
        expired: result.expired,
        fullyFunded: result.fullyFunded,
        alreadyTerminal: result.alreadyTerminal,
        alreadyIneligible: result.alreadyIneligible,
        stale: result.stale,
        invalidIntegrity: result.invalidIntegrity,
        failed: result.failed,
        pages: result.pages,
        truncated: result.truncated,
      })
    );
  }
);

export const scheduledResolveLessonBookingAttendanceOutcomes = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 5 minutes',
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { sweepLessonBookingAttendanceOutcomes } = await loadLessonOutcomeSweep();
    const result = await sweepLessonBookingAttendanceOutcomes(getAdminFirestore());
    console.log('Lesson booking attendance outcome sweep completed.', {
      candidateSource: result.candidateSource,
      candidateDocsRead: result.candidateDocsRead,
      workCandidatesSelected: result.workCandidatesSelected,
      idempotencyHits: result.idempotencyHits,
      idempotencyMisses: result.idempotencyMisses,
      outcomeDeadlineCandidates: result.outcomeDeadlineCandidates,
      instructorWindowCandidates: result.instructorWindowCandidates,
      resolved: result.resolved,
      issuesOpened: result.issuesOpened,
      futureCandidatesSkipped: result.futureCandidatesSkipped,
      pages: result.pages,
      truncated: result.truncated,
    });
  }
);

export const scheduledResolveCourseEnrollmentOutcomes = onSchedule(
  {
    ...stagingHttpCanaryRuntime,
    schedule: 'every 5 minutes',
    timeZone: 'UTC',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const { sweepCourseEnrollmentOutcomes } = await loadEnrollmentOutcomeSweep();
    const result = await sweepCourseEnrollmentOutcomes(getAdminFirestore());
    console.log('CourseEnrollment outcome sweep completed.', result);
  }
);

export const syncLessonBookingAttendanceOutcomeWork = onDocumentWritten(
  {
    ...stagingHttpCanaryRuntime,
    document: 'bookings/{bookingId}',
    region: 'us-central1',
    cpu: 1,
    memory: '256MiB',
    maxInstances: 10,
    retry: true,
  },
  async (event) => {
    const beforeData = event.data?.before.exists
      ? (event.data.before.data() as Record<string, unknown>)
      : undefined;
    const afterData = event.data?.after.exists
      ? (event.data.after.data() as Record<string, unknown>)
      : undefined;
    const { syncLessonBookingAttendanceOutcomeWorkForBookingWrite } = await loadLessonOutcomeWork();
    const outcome = await syncLessonBookingAttendanceOutcomeWorkForBookingWrite(
      getAdminFirestore(),
      {
        rawBookingId: event.params.bookingId,
        beforeData,
        afterData,
      }
    );
    console.log('Lesson booking attendance outcome work synchronized.', { outcome });
  }
);

export const syncCourseEnrollmentOutcomeWork = onDocumentWritten(
  {
    ...stagingHttpCanaryRuntime,
    document: 'course_enrollments/{enrollmentId}',
    region: 'us-central1',
    cpu: 1,
    memory: '256MiB',
    maxInstances: 10,
    retry: true,
  },
  async (event) => {
    const afterData = event.data?.after.exists
      ? (event.data.after.data() as Record<string, unknown>)
      : undefined;
    const { syncCourseEnrollmentOutcomeWorkForEnrollmentWrite } = await loadEnrollmentOutcomeWork();
    const outcome = await syncCourseEnrollmentOutcomeWorkForEnrollmentWrite(getAdminFirestore(), {
      rawEnrollmentId: event.params.enrollmentId,
      afterData,
    });
    console.log('CourseEnrollment outcome work synchronized.', { outcome });
  }
);

// Startup lasts until the handler of this container is loaded as well.
void ownModule.then(markModulesLoaded);
