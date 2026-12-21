import { FieldPath, type Firestore, type Query } from 'firebase-admin/firestore';
import {
  ADMIN_IDENTITY_READ_MODEL_PAGE_SIZE_DEFAULT,
  AccountIdSchema,
  AggregateRevisionSchema,
  INSTRUCTOR_DELETE_AVAILABILITY_SCAN_LIMIT,
  INSTRUCTOR_UNLINK_COMMITMENT_SCAN_LIMIT,
  InstructorIdSchema,
  ParticipantIdSchema,
  QueryAdminIdentityReadModelsResultSchema,
  countInstructorFutureCommitments,
  decodeAdminIdentityListCursor,
  diagnoseAccountIdentity,
  diagnoseParticipantIdentity,
  encodeAdminIdentityListCursor,
  instructorDeleteBlockedByAvailabilityCleanup,
  instructorUnlinkBlockedByFutureCommitments,
  parseInstructorCatalogRevision,
  timestampFromDate,
  type AccountId,
  type AdminAccountDetailReadModel,
  type AdminAccountListItem,
  type AdminEligibleParticipantItem,
  type AdminIdentityAuthorizedAction,
  type AdminInstructorDetailReadModel,
  type AdminInstructorListItem,
  type AdminParticipantDetailReadModel,
  type AdminParticipantListItem,
  type IdentityDiagnostic,
  type InstructorCatalogDeleteBlockReason,
  type InstructorId,
  type Participant,
  type ParticipantId,
  type ParticipantManagement,
  type QueryAdminIdentityReadModelsInput,
  type QueryAdminIdentityReadModelsResult,
  type ReadModelAdministratorActor,
  LIVE_CANONICAL_READ_SCOPE,
  identityDocumentMatchesReadScope,
  type CanonicalReadScope,
} from '@ski-academy/shared-domain';
import {
  parseAccount,
  parseActiveOwnerGuard,
  parseParticipant,
  parseParticipantBlock,
  parseParticipantManagement,
} from '../participantAccess/participantAccessStore';
import { parseBooking, parseInstructorCatalog } from '../bookings/bookingStore';
import { parseCourseDay } from '../courses/courseStore';
import { parseAdministrativeAvailabilityBlock } from '../availability/administrativeAvailabilityBlockStore';
import { sanitizeInstructorPresentationAvatarUrl } from './instructorPresentationAvatar';
import {
  createReadModelRequestContext,
  type ReadModelRequestContext,
} from './readModelRequestContext';
import { queryDocsMatchingReadScope } from './readModelScope';

export class InvalidAdminIdentityReadCursorError extends Error {
  constructor() {
    super('The Admin identity cursor is invalid for this query.');
    this.name = 'InvalidAdminIdentityReadCursorError';
  }
}

const PREFIX_END = '\uf8ff';
const COUNT_SCAN_LIMIT = 51;

type ActorAuthority = {
  readonly accountId: AccountId;
  readonly systemRole?: 'owner';
};

function pageSizeOf(value: number | undefined): number {
  return value ?? ADMIN_IDENTITY_READ_MODEL_PAGE_SIZE_DEFAULT;
}

function readString(data: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = data?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function emailOf(data: Record<string, unknown> | undefined): string | undefined {
  const email = readString(data, 'email');
  if (!email || !email.includes('@') || email.length > 320) return undefined;
  return email.toLowerCase();
}

function displayNameOf(data: Record<string, unknown> | undefined, fallback: string): string {
  return readString(data, 'displayName') ?? readString(data, 'name') ?? fallback;
}

function roleProjection(data: Record<string, unknown> | undefined): AdminAccountListItem['role'] {
  return {
    role: data?.role === 'admin' ? 'admin' : 'user',
    ...(data?.systemRole === 'owner' ? { systemRole: 'owner' as const } : {}),
  };
}

function instructorLinkOf(
  data: Record<string, unknown> | undefined
): AdminAccountListItem['instructorLink'] {
  const instructorId = InstructorIdSchema.safeParse(data?.instructorId);
  return {
    isInstructor: data?.isInstructor === true || instructorId.success,
    ...(instructorId.success ? { instructorId: instructorId.data } : {}),
  };
}

function decodeCursor(cursor: string | undefined): {
  readonly documentId: string;
  readonly sortKey?: string;
} | undefined {
  if (!cursor) return undefined;
  try {
    return decodeAdminIdentityListCursor(cursor);
  } catch {
    throw new InvalidAdminIdentityReadCursorError();
  }
}

async function loadActorAuthority(
  firestore: Firestore,
  actor: ReadModelAdministratorActor,
  readContext: ReadModelRequestContext
): Promise<ActorAuthority> {
  const snapshot = await readContext.account(actor.accountId);
  const data = snapshot.data() as Record<string, unknown> | undefined;
  return {
    accountId: actor.accountId,
    ...(data?.systemRole === 'owner' ? { systemRole: 'owner' as const } : {}),
  };
}

async function queryActiveManagementForAccount(
  firestore: Firestore,
  accountId: AccountId,
  readContext: ReadModelRequestContext
): Promise<ParticipantManagement[]> {
  const snapshot = await readContext.activeManagementForAccount(accountId);
  return snapshot.docs
    .map((doc) => parseParticipantManagement(doc.data() as Record<string, unknown>))
    .filter(
      (value): value is ParticipantManagement =>
        value?.accountId === accountId && value.status === 'active'
    );
}

async function queryActiveManagementForParticipant(
  firestore: Firestore,
  participantId: ParticipantId,
  readContext: ReadModelRequestContext
): Promise<ParticipantManagement[]> {
  const snapshot = await readContext.activeManagementForParticipant(participantId);
  return snapshot.docs
    .map((doc) => parseParticipantManagement(doc.data() as Record<string, unknown>))
    .filter(
      (value): value is ParticipantManagement =>
        value?.participantId === participantId && value.status === 'active'
    );
}

async function countQuery(query: Query): Promise<number> {
  try {
    const snapshot = await query.limit(COUNT_SCAN_LIMIT).get();
    return snapshot.size;
  } catch {
    return 0;
  }
}

function accountActions(input: {
  readonly actor: ActorAuthority;
  readonly accountId: AccountId;
  readonly lifecycle: AdminAccountListItem['lifecycle'];
  readonly revision?: number;
  readonly targetSystemRole?: 'owner';
  readonly missingSelf: boolean;
  readonly hasInstructorLink?: boolean;
  readonly linkedInstructorAvailable?: boolean;
}): AdminIdentityAuthorizedAction[] {
  const actions: AdminIdentityAuthorizedAction[] = [];
  const revision = AggregateRevisionSchema.parse(input.revision ?? 1);
  if (
    input.lifecycle === 'active' &&
    input.targetSystemRole !== 'owner' &&
    input.linkedInstructorAvailable !== true
  ) {
    actions.push({ kind: 'disable_account', expectedRevision: revision });
  }
  if (input.lifecycle === 'disabled') {
    actions.push({ kind: 'enable_account', expectedRevision: revision });
  }
  if (input.revision !== undefined) {
    actions.push({ kind: 'update_account_contact_as_administrator', expectedRevision: revision });
  }
  // change_account_role requires a parseable Account revision. Never advertise for
  // uninitialized / non-canonical docs (would fabricate expectedRevision and fail parseAccount).
  if (
    input.actor.systemRole === 'owner' &&
    input.targetSystemRole !== 'owner' &&
    input.revision !== undefined &&
    input.lifecycle !== 'uninitialized' &&
    input.actor.accountId !== input.accountId
  ) {
    actions.push({
      kind: 'change_account_role',
      expectedRevision: AggregateRevisionSchema.parse(input.revision),
    });
  }
  if (input.lifecycle !== 'disabled' && input.missingSelf) {
    actions.push({ kind: 'provision_self_participant_for_account', expectedRevision: revision });
  }
  if (input.lifecycle === 'active') {
    actions.push({ kind: 'create_managed_dependent_participant', expectedRevision: revision });
    if (!input.hasInstructorLink) {
      actions.push({ kind: 'link_account_instructor_catalog', expectedRevision: revision });
    }
  }
  return actions.slice(0, 8);
}

function participantActions(input: {
  readonly lifecycle: 'active' | 'archived';
  readonly revision: number;
  readonly classification: AdminParticipantListItem['classification'];
  readonly managementRevision?: number;
  readonly archiveBlockedByCommitments: boolean;
  readonly ownerGuardRepairable: boolean;
}): AdminIdentityAuthorizedAction[] {
  const actions: AdminIdentityAuthorizedAction[] = [];
  const revision = AggregateRevisionSchema.parse(input.revision);
  const managementRevision =
    input.managementRevision === undefined
      ? undefined
      : AggregateRevisionSchema.parse(input.managementRevision);
  if (input.lifecycle === 'active') {
    actions.push({ kind: 'update_participant_profile', expectedRevision: revision });
    if (!input.archiveBlockedByCommitments) {
      actions.push({ kind: 'archive_participant', expectedRevision: revision });
    }
  }
  if (input.lifecycle === 'archived') {
    actions.push({ kind: 'reactivate_participant', expectedRevision: revision });
  }
  if (input.lifecycle === 'active' && input.classification === 'unmanaged_guest') {
    actions.push({
      kind: 'assign_participant_management_as_administrator',
      expectedRevision: revision,
    });
  }
  if (
    input.lifecycle === 'active' &&
    input.classification === 'dependent' &&
    managementRevision !== undefined
  ) {
    actions.push({
      kind: 'revoke_participant_management',
      expectedRevision: managementRevision,
    });
  }
  if (input.ownerGuardRepairable) {
    actions.push({
      kind: 'repair_participant_management_owner_guard',
      expectedRevision: revision,
    });
  }
  return actions.slice(0, 8);
}

function instructorActions(input: {
  readonly revision: number;
  readonly isAvailable: boolean;
  readonly linkedAccountId?: AccountId;
  readonly linkedAccountRevision?: number;
  readonly linkedAccountLifecycle?: 'active' | 'disabled' | 'uninitialized';
  readonly unlinkBlockedByCommitments?: boolean;
  readonly deletionAllowed?: boolean;
}): AdminIdentityAuthorizedAction[] {
  const revision = AggregateRevisionSchema.parse(input.revision);
  const linkedAccountRevision =
    input.linkedAccountRevision === undefined
      ? undefined
      : AggregateRevisionSchema.parse(input.linkedAccountRevision);
  const actions: AdminIdentityAuthorizedAction[] = [
    { kind: 'update_instructor_catalog_profile', expectedRevision: revision },
  ];
  if (input.isAvailable) {
    actions.push({ kind: 'deactivate_instructor_catalog', expectedRevision: revision });
  } else if (input.linkedAccountLifecycle !== 'disabled') {
    actions.push({ kind: 'reactivate_instructor_catalog', expectedRevision: revision });
  }
  if (!input.linkedAccountId) {
    // Link uses Account expectedRevision from the Account picker at call time.
    actions.push({ kind: 'link_account_instructor_catalog', expectedRevision: revision });
  } else if (linkedAccountRevision !== undefined && input.unlinkBlockedByCommitments !== true) {
    actions.push({
      kind: 'unlink_account_instructor_catalog',
      expectedRevision: linkedAccountRevision,
    });
  }
  if (input.deletionAllowed === true) {
    actions.push({ kind: 'delete_instructor_catalog_entry', expectedRevision: revision });
  }
  return actions.slice(0, 8);
}

function looksLikePhoneSearch(search: string): boolean {
  const digits = search.replace(/\D/g, '');
  return digits.length >= 6 && (/^\+/.test(search) || /^[\d\s()-]+$/.test(search));
}

async function paginateCollection(
  firestore: Firestore,
  collection: string,
  input: {
    search?: string;
    pageSize?: number;
    cursor?: string;
    role?: 'admin' | 'user';
  },
  searchField: 'displayName' | 'name',
  readScope: CanonicalReadScope
): Promise<{ readonly docs: FirebaseFirestore.QueryDocumentSnapshot[]; readonly hasMore: boolean }> {
  const size = pageSizeOf(input.pageSize);
  const cursor = decodeCursor(input.cursor);
  const search = input.search?.trim();
  const roleFilter = collection === 'users' ? input.role : undefined;
  let query: Query = firestore.collection(collection);
  if (roleFilter) {
    query = query.where('role', '==', roleFilter);
  }

  if (search) {
    const asId =
      collection === 'users'
        ? AccountIdSchema.safeParse(search)
        : collection === 'participants'
          ? ParticipantIdSchema.safeParse(search)
          : InstructorIdSchema.safeParse(search);
    if (collection === 'users' && search.includes('@')) {
      let emailQuery: Query = firestore.collection(collection).where('email', '==', search.toLowerCase());
      if (roleFilter) {
        emailQuery = emailQuery.where('role', '==', roleFilter);
      }
      const snapshot = await emailQuery.limit(size + 1).get();
      return {
        docs: queryDocsMatchingReadScope(snapshot.docs.slice(0, size), readScope, 'identity'),
        hasMore: snapshot.docs.length > size,
      };
    }
    if (collection === 'users' && looksLikePhoneSearch(search)) {
      let phoneQuery: Query = firestore.collection(collection).where('phoneNumber', '==', search);
      if (roleFilter) {
        phoneQuery = phoneQuery.where('role', '==', roleFilter);
      }
      const snapshot = await phoneQuery.limit(size + 1).get();
      return {
        docs: queryDocsMatchingReadScope(snapshot.docs.slice(0, size), readScope, 'identity'),
        hasMore: snapshot.docs.length > size,
      };
    }
    if (asId.success) {
      const snapshot = await firestore.collection(collection).doc(asId.data).get();
      if (!snapshot.exists || !identityDocumentMatchesReadScope(readScope, snapshot.data() ?? {})) {
        return { docs: [], hasMore: false };
      }
      if (roleFilter) {
        const data = snapshot.data() as Record<string, unknown> | undefined;
        if (data?.role !== roleFilter) {
          return { docs: [], hasMore: false };
        }
      }
      return {
        docs: [snapshot as FirebaseFirestore.QueryDocumentSnapshot],
        hasMore: false,
      };
    }
    query = query
      .where(searchField, '>=', search)
      .where(searchField, '<=', `${search}${PREFIX_END}`)
      .orderBy(searchField)
      .orderBy(FieldPath.documentId());
    if (cursor?.sortKey) {
      query = query.startAfter(cursor.sortKey, cursor.documentId);
    } else if (cursor) {
      query = query.startAfter(cursor.documentId);
    }
  } else {
    query = query.orderBy(FieldPath.documentId());
    if (cursor) {
      query = query.startAfter(cursor.documentId);
    }
  }

  const snapshot = await query.limit(size + 1).get();
  return {
    docs: queryDocsMatchingReadScope(snapshot.docs, readScope, 'identity').slice(0, size),
    hasMore: snapshot.docs.length > size,
  };
}

async function buildAccountListItem(
  firestore: Firestore,
  actor: ActorAuthority,
  accountId: AccountId,
  data: Record<string, unknown>,
  readContext: ReadModelRequestContext
): Promise<AdminAccountListItem> {
  const account = parseAccount(data);
  const management = await queryActiveManagementForAccount(firestore, accountId, readContext);
  const selfCount = management.filter((item) => item.authority === 'self').length;
  const lifecycle: AdminAccountListItem['lifecycle'] = account
    ? account.lifecycle.status
    : 'uninitialized';
  const diagnostics = diagnoseAccountIdentity({
    profileExists: true,
    ...(account ? { account } : {}),
    activeSelfManagementCount: selfCount,
    activeManagementCount: management.length,
    ownerGuardPresent: false,
    ownerGuardMatchesUniqueSelf: false,
    instructorCatalogExists: true,
    ...(instructorLinkOf(data).instructorId
      ? { linkedInstructorId: instructorLinkOf(data).instructorId }
      : {}),
  });
  const linkedInstructorId = instructorLinkOf(data).instructorId;
  let linkedInstructorAvailable = false;
  if (linkedInstructorId) {
    try {
      const catalogSnap = await readContext.instructor(linkedInstructorId);
      linkedInstructorAvailable =
        catalogSnap.exists &&
        (catalogSnap.data() as Record<string, unknown> | undefined)?.isAvailable !== false;
    } catch {
      linkedInstructorAvailable = false;
    }
  }
  return {
    accountId,
    displayName: displayNameOf(data, accountId),
    ...(emailOf(data) ? { email: emailOf(data) } : {}),
    lifecycle,
    role: roleProjection(data),
    managedParticipantCount: management.length,
    instructorLink: instructorLinkOf(data),
    diagnosticCount: diagnostics.length,
    ...(account ? { revision: account.revision, updatedAt: account.updatedAt } : {}),
    authorizedActions: accountActions({
      actor,
      accountId,
      lifecycle,
      ...(account ? { revision: account.revision } : {}),
      ...(roleProjection(data).systemRole === 'owner' ? { targetSystemRole: 'owner' } : {}),
      missingSelf: selfCount === 0,
      hasInstructorLink: Boolean(linkedInstructorId),
      linkedInstructorAvailable,
    }),
  };
}

async function buildAccountDetail(
  firestore: Firestore,
  actor: ActorAuthority,
  accountId: AccountId,
  data: Record<string, unknown>,
  readContext: ReadModelRequestContext
): Promise<AdminAccountDetailReadModel> {
  const listItem = await buildAccountListItem(
    firestore,
    actor,
    accountId,
    data,
    readContext
  );
  const management = await queryActiveManagementForAccount(
    firestore,
    accountId,
    readContext
  );
  const selfManagement = management.filter((item) => item.authority === 'self');
  const participants = await Promise.all(
    management.map(async (item) => {
      const snapshot = await readContext.participant(item.participantId);
      const participant = parseParticipant(snapshot.data() as Record<string, unknown> | undefined);
      return {
        participantId: item.participantId,
        participantManagementId: item.participantManagementId,
        displayName: participant?.displayName ?? item.participantId,
        authority: item.authority,
        lifecycle: participant?.lifecycle.status === 'archived' ? ('archived' as const) : ('active' as const),
        revision: participant?.revision ?? AggregateRevisionSchema.parse(1),
        ...(participant?.skillLevel ? { skillLevel: participant.skillLevel } : {}),
        ...(participant?.discipline ? { discipline: participant.discipline } : {}),
        ...(participant && participant.age.kind !== 'unknown'
          ? { age: participant.age }
          : {}),
      };
    })
  );
  const uniqueSelf = selfManagement.length === 1 ? selfManagement[0] : undefined;
  const guardSnapshot = uniqueSelf
    ? await firestore
        .collection('participant_management_active_owner')
        .doc(uniqueSelf.participantId)
        .get()
    : undefined;
  const ownerGuard = parseActiveOwnerGuard(
    guardSnapshot?.exists ? (guardSnapshot.data() as Record<string, unknown>) : undefined
  );
  const linkedInstructorId = listItem.instructorLink.instructorId;
  const catalogExists = linkedInstructorId
    ? (await readContext.instructor(linkedInstructorId)).exists
    : true;
  const diagnostics = diagnoseAccountIdentity({
    profileExists: true,
    ...(parseAccount(data) ? { account: parseAccount(data) } : {}),
    activeSelfManagementCount: selfManagement.length,
    activeManagementCount: management.length,
    ownerGuardPresent: ownerGuard !== undefined,
    ownerGuardMatchesUniqueSelf: Boolean(
      uniqueSelf &&
        ownerGuard &&
        ownerGuard.accountId === uniqueSelf.accountId &&
        ownerGuard.participantManagementId === uniqueSelf.participantManagementId
    ),
    instructorCatalogExists: catalogExists,
    ...(linkedInstructorId ? { linkedInstructorId } : {}),
  });
  const ownerGuardRepair = diagnostics.find(
    (item) => item.safeRepairKind === 'repair_participant_management_owner_guard'
  );
  const authorizedActions = [
    ...listItem.authorizedActions.filter(
      (action) => action.kind !== 'repair_participant_management_owner_guard'
    ),
    ...(ownerGuardRepair && uniqueSelf
      ? [
          {
            kind: 'repair_participant_management_owner_guard' as const,
            expectedRevision: AggregateRevisionSchema.parse(uniqueSelf.revision),
          },
        ]
      : []),
  ].slice(0, 8);
  return {
    ...listItem,
    managedParticipants: participants.slice(0, 50),
    diagnostics: diagnostics.slice(0, 32),
    diagnosticCount: diagnostics.length,
    authorizedActions,
    ...(readString(data, 'phoneNumber') ? { phoneNumber: readString(data, 'phoneNumber') } : {}),
  };
}

function classificationOf(
  participant: Participant,
  management: readonly ParticipantManagement[]
): AdminParticipantListItem['classification'] {
  if (participant.management.kind === 'unmanaged_guest') return 'unmanaged_guest';
  const owner = management.find((item) => item.status === 'active');
  return owner?.authority === 'self' ? 'self' : 'dependent';
}

async function countParticipantBlocks(
  firestore: Firestore,
  participantId: ParticipantId
): Promise<number> {
  const snapshot = await firestore
    .collection('participant_blocks')
    .where('participantId', '==', participantId)
    .where('status', '==', 'active')
    .limit(COUNT_SCAN_LIMIT)
    .get();
  return snapshot.docs.filter((doc) => {
    const block = parseParticipantBlock(doc.data());
    return block?.participantId === participantId && block.status === 'active';
  }).length;
}

async function buildParticipantListItem(
  firestore: Firestore,
  participant: Participant,
  readContext: ReadModelRequestContext
): Promise<AdminParticipantListItem> {
  const management = await queryActiveManagementForParticipant(
    firestore,
    participant.participantId,
    readContext
  );
  const classification = classificationOf(participant, management);
  const owner = management.find((item) => item.status === 'active');
  const diagnostics = diagnoseParticipantIdentity({
    participantId: participant.participantId,
    managementKind: participant.management.kind,
    activeManagementCount: management.length,
    ownerGuardPresent: false,
    ownerGuardMatchesUniqueOwner: false,
  });
  return {
    participantId: participant.participantId,
    displayName: participant.displayName,
    classification,
    lifecycle: participant.lifecycle.status,
    blockedInstructorCount: await countParticipantBlocks(
      firestore,
      participant.participantId
    ),
    managingAccountCount: management.length,
    diagnosticCount: diagnostics.length,
    revision: participant.revision,
    authorizedActions: participantActions({
      lifecycle: participant.lifecycle.status,
      revision: participant.revision,
      classification,
      ...(owner ? { managementRevision: owner.revision } : {}),
      archiveBlockedByCommitments: false,
      ownerGuardRepairable: false,
    }),
    updatedAt: participant.updatedAt,
  };
}

async function buildParticipantDetail(
  firestore: Firestore,
  participant: Participant,
  readContext: ReadModelRequestContext
): Promise<AdminParticipantDetailReadModel> {
  const management = await queryActiveManagementForParticipant(
    firestore,
    participant.participantId,
    readContext
  );
  const listItem = await buildParticipantListItem(firestore, participant, readContext);
  const uniqueOwner = management.length === 1 ? management[0] : undefined;
  const guardSnapshot = await firestore
    .collection('participant_management_active_owner')
    .doc(participant.participantId)
    .get();
  const ownerGuard = parseActiveOwnerGuard(
    guardSnapshot.exists ? (guardSnapshot.data() as Record<string, unknown>) : undefined
  );
  const diagnostics = diagnoseParticipantIdentity({
    participantId: participant.participantId,
    managementKind: participant.management.kind,
    activeManagementCount: management.length,
    ownerGuardPresent: ownerGuard !== undefined,
    ownerGuardMatchesUniqueOwner: Boolean(
      uniqueOwner &&
        ownerGuard &&
        ownerGuard.accountId === uniqueOwner.accountId &&
        ownerGuard.participantManagementId === uniqueOwner.participantManagementId
    ),
  });
  const managers = await Promise.all(
    management.map(async (item) => {
      const accountSnap = await readContext.account(item.accountId);
      return {
        accountId: item.accountId,
        participantManagementId: item.participantManagementId,
        displayName: displayNameOf(accountSnap.data() as Record<string, unknown> | undefined, item.accountId),
        authority: item.authority,
        managementRevision: item.revision,
      };
    })
  );
  const relationshipCount = await countQuery(
    firestore.collection('instructor_relationships').where('participantId', '==', participant.participantId)
  );
  const bookingScan = await firestore
    .collection('bookings')
    .where('party.participantIds', 'array-contains', participant.participantId)
    .limit(33)
    .get();
  const enrollmentScan = await firestore
    .collection('course_enrollments')
    .where('participantId', '==', participant.participantId)
    .limit(33)
    .get();
  const archiveBlockedByCommitments =
    bookingScan.size > 32 ||
    enrollmentScan.size > 32 ||
    bookingScan.docs.some((doc) => {
      const status = (doc.data() as { lifecycle?: { status?: string } }).lifecycle?.status;
      return status !== 'cancelled' && status !== 'completed' && status !== 'no_show';
    }) ||
    enrollmentScan.docs.some((doc) => {
      const status = (doc.data() as { lifecycle?: { status?: string } }).lifecycle?.status;
      return (
        status !== 'cancelled' &&
        status !== 'withdrawn' &&
        status !== 'completed' &&
        status !== 'no_show'
      );
    });
  return {
    ...listItem,
    profile: {
      displayName: participant.displayName,
      age: participant.age,
      skillLevel: participant.skillLevel,
      discipline: participant.discipline,
      ...(participant.instructorComment === undefined
        ? {}
        : { instructorComment: participant.instructorComment }),
    },
    managers: managers.slice(0, 8),
    instructorRelationshipCount: relationshipCount,
    diagnostics: diagnostics.slice(0, 32),
    diagnosticCount: diagnostics.length,
    archiveBlockedByCommitments,
    authorizedActions: participantActions({
      lifecycle: participant.lifecycle.status,
      revision: participant.revision,
      classification: listItem.classification,
      ...(uniqueOwner ? { managementRevision: uniqueOwner.revision } : {}),
      archiveBlockedByCommitments,
      ownerGuardRepairable: diagnostics.some(
        (item) => item.safeRepairKind === 'repair_participant_management_owner_guard'
      ),
    }),
  };
}

async function findLinkedAccount(
  firestore: Firestore,
  instructorId: InstructorId,
  catalogLinkedAccountId: string | undefined,
  readContext: ReadModelRequestContext
): Promise<
  | {
      accountId: AccountId;
      revision?: number;
      displayName?: string;
      lifecycle?: 'active' | 'disabled' | 'uninitialized';
    }
  | undefined
> {
  if (catalogLinkedAccountId) {
    const parsedId = AccountIdSchema.safeParse(catalogLinkedAccountId);
    if (parsedId.success) {
      const snapshot = await readContext.account(parsedId.data);
      if (snapshot.exists) {
        const data = snapshot.data() as Record<string, unknown>;
        const account = parseAccount(data);
        return {
          accountId: parsedId.data,
          ...(account ? { revision: account.revision, lifecycle: account.lifecycle.status } : {}),
          displayName: displayNameOf(data, parsedId.data),
        };
      }
    }
  }
  const snapshot = await readContext.linkedAccountForInstructor(instructorId);
  if (snapshot.empty) return undefined;
  const accountId = AccountIdSchema.safeParse(snapshot.docs[0]!.id);
  if (!accountId.success) return undefined;
  const data = snapshot.docs[0]!.data() as Record<string, unknown>;
  const account = parseAccount(data);
  return {
    accountId: accountId.data,
    ...(account ? { revision: account.revision, lifecycle: account.lifecycle.status } : {}),
    displayName: displayNameOf(data, accountId.data),
  };
}

async function loadInstructorCommitmentCounts(
  firestore: Firestore,
  instructorId: InstructorId
): Promise<{
  readonly futureLessonCommitmentCount: number;
  readonly futureCourseDayAssignmentCount: number;
  readonly unlinkBlockedByCommitments: boolean;
}> {
  const now = timestampFromDate(new Date());
  let bookingDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  let courseDayDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  try {
    bookingDocs = (
      await firestore
        .collection('bookings')
        .where('occurrence.instructorId', '==', instructorId)
        .limit(INSTRUCTOR_UNLINK_COMMITMENT_SCAN_LIMIT + 1)
        .get()
    ).docs;
  } catch {
    bookingDocs = [];
  }
  try {
    courseDayDocs = (
      await firestore
        .collectionGroup('days')
        .where('actualInstructorIds', 'array-contains', instructorId)
        .limit(INSTRUCTOR_UNLINK_COMMITMENT_SCAN_LIMIT + 1)
        .get()
    ).docs;
  } catch {
    courseDayDocs = [];
  }
  const bookings = bookingDocs
    .map((doc) => parseBooking(doc.data() as Record<string, unknown>))
    .filter((booking): booking is NonNullable<typeof booking> => booking !== undefined);
  const courseDays = courseDayDocs
    .map((doc) => parseCourseDay(doc.data() as Record<string, unknown>))
    .filter((day): day is NonNullable<typeof day> => day !== undefined);
  const counts = countInstructorFutureCommitments({ bookings, courseDays, now });
  return {
    ...counts,
    unlinkBlockedByCommitments: instructorUnlinkBlockedByFutureCommitments({
      bookings,
      courseDays,
      now,
      bookingScanCapped: bookingDocs.length > INSTRUCTOR_UNLINK_COMMITMENT_SCAN_LIMIT,
      courseDayScanCapped: courseDayDocs.length > INSTRUCTOR_UNLINK_COMMITMENT_SCAN_LIMIT,
      unparsedCommitmentCount:
        bookingDocs.length - bookings.length + (courseDayDocs.length - courseDays.length),
    }),
  };
}

async function loadInstructorAvailabilityCleanupState(
  firestore: Firestore,
  instructorId: InstructorId
): Promise<{
  readonly activeAvailabilityBlockCount: number;
  readonly availabilityCleanupBlocked: boolean;
}> {
  let blockDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  try {
    blockDocs = (
      await firestore
        .collection('administrative_availability_blocks')
        .where('instructorId', '==', instructorId)
        .limit(INSTRUCTOR_DELETE_AVAILABILITY_SCAN_LIMIT + 1)
        .get()
    ).docs;
  } catch {
    blockDocs = [];
  }
  const parsed = blockDocs
    .map((doc) => parseAdministrativeAvailabilityBlock(doc.data() as Record<string, unknown>))
    .filter((block): block is NonNullable<typeof block> => block !== undefined);
  const activeCount = parsed.filter((block) => block.lifecycle === 'active').length;
  return {
    activeAvailabilityBlockCount: activeCount,
    availabilityCleanupBlocked: instructorDeleteBlockedByAvailabilityCleanup({
      activeBlockCount: activeCount,
      blockScanCapped: blockDocs.length > INSTRUCTOR_DELETE_AVAILABILITY_SCAN_LIMIT,
      unparsedBlockCount: blockDocs.length - parsed.length,
    }),
  };
}

async function buildInstructorListItem(
  firestore: Firestore,
  instructorId: InstructorId,
  data: Record<string, unknown>,
  readContext: ReadModelRequestContext
): Promise<AdminInstructorListItem | undefined> {
  const parsed = parseInstructorCatalog(instructorId, data);
  if (!parsed) return undefined;
  const revision = parseInstructorCatalogRevision(data);
  const isAvailable = data.isAvailable !== false;
  const catalogLinkedAccountId =
    typeof data.linkedAccountId === 'string' ? data.linkedAccountId : undefined;
  const linked = await findLinkedAccount(
    firestore,
    instructorId,
    catalogLinkedAccountId,
    readContext
  );
  const specialty =
    data.specialty === 'ski' || data.specialty === 'snowboard' || data.specialty === 'both'
      ? data.specialty
      : undefined;
  const pricePerHourKZT =
    typeof parsed.pricePerHourKZT === 'number' && Number.isFinite(parsed.pricePerHourKZT)
      ? Math.round(parsed.pricePerHourKZT)
      : undefined;
  return {
    instructorId,
    name: parsed.name,
    ...(specialty ? { specialty } : {}),
    isAvailable,
    ...(linked ? { linkedAccountId: linked.accountId } : {}),
    ...(linked?.displayName ? { linkedAccountDisplayName: linked.displayName } : {}),
    ...(pricePerHourKZT !== undefined && pricePerHourKZT > 0 ? { pricePerHourKZT } : {}),
    revision,
    authorizedActions: instructorActions({
      revision,
      isAvailable,
      ...(linked
        ? {
            linkedAccountId: linked.accountId,
            linkedAccountRevision: linked.revision,
            linkedAccountLifecycle: linked.lifecycle,
          }
        : {}),
    }),
  };
}

async function buildInstructorDetail(
  firestore: Firestore,
  instructorId: InstructorId,
  data: Record<string, unknown>,
  readContext: ReadModelRequestContext
): Promise<AdminInstructorDetailReadModel | undefined> {
  const listItem = await buildInstructorListItem(firestore, instructorId, data, readContext);
  if (!listItem) return undefined;
  const [commitments, availability, courseRosterCount, courseDayAssignmentCount] = await Promise.all([
    loadInstructorCommitmentCounts(firestore, instructorId),
    loadInstructorAvailabilityCleanupState(firestore, instructorId),
    countQuery(
      firestore.collection('courses').where('instructorRosterIds', 'array-contains', instructorId)
    ),
    countQuery(
      firestore.collectionGroup('days').where('actualInstructorIds', 'array-contains', instructorId)
    ),
  ]);
  const diagnostics: IdentityDiagnostic[] = [];
  let linkedLifecycle = (
    await findLinkedAccount(
      firestore,
      instructorId,
      typeof data.linkedAccountId === 'string' ? data.linkedAccountId : listItem.linkedAccountId,
      readContext
    )
  )?.lifecycle;
  if (listItem.linkedAccountId) {
    const accountSnap = await readContext.account(listItem.linkedAccountId);
    const linkedId = readString(accountSnap.data() as Record<string, unknown> | undefined, 'instructorId');
    if (linkedId !== instructorId) {
      diagnostics.push({
        diagnosticType: 'account_instructor_link_mismatch',
        severity: 'error',
        subject: `account:${listItem.linkedAccountId}`,
        evidence: 'linked Account.instructorId does not match this catalog entry',
        safeRepairAvailable: false,
      });
    }
    const account = parseAccount(accountSnap.data() as Record<string, unknown> | undefined);
    linkedLifecycle = account?.lifecycle.status ?? linkedLifecycle;
  }
  const avatarUrl = sanitizeInstructorPresentationAvatarUrl(readString(data, 'avatarUrl'));
  const hasLinkMismatch = diagnostics.some(
    (item) => item.diagnosticType === 'account_instructor_link_mismatch'
  );
  const deleteBlockedReason: InstructorCatalogDeleteBlockReason | undefined =
    commitments.unlinkBlockedByCommitments
      ? 'future_commitments'
      : availability.availabilityCleanupBlocked
        ? 'availability_cleanup_required'
        : undefined;
  const deletionAllowed =
    !commitments.unlinkBlockedByCommitments &&
    !availability.availabilityCleanupBlocked &&
    !hasLinkMismatch;
  return {
    ...listItem,
    authorizedActions: instructorActions({
      revision: listItem.revision,
      isAvailable: listItem.isAvailable,
      unlinkBlockedByCommitments: commitments.unlinkBlockedByCommitments,
      deletionAllowed,
      ...(listItem.linkedAccountId
        ? {
            linkedAccountId: listItem.linkedAccountId,
            linkedAccountRevision: (
              await findLinkedAccount(
                firestore,
                instructorId,
                listItem.linkedAccountId,
                readContext
              )
            )?.revision,
            linkedAccountLifecycle: linkedLifecycle,
          }
        : {}),
    }),
    ...(readString(data, 'bio') ? { bio: readString(data, 'bio') } : {}),
    ...(readString(data, 'bioRu') ? { bioRu: readString(data, 'bioRu') } : {}),
    ...(readString(data, 'bioEn') ? { bioEn: readString(data, 'bioEn') } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(readString(data, 'phoneNumber') ? { phoneNumber: readString(data, 'phoneNumber') } : {}),
    ...(readString(data, 'publicPhoneNumber')
      ? { publicPhoneNumber: readString(data, 'publicPhoneNumber') }
      : {}),
    ...(Array.isArray(data.languages)
      ? {
          languages: data.languages
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
            .slice(0, 16),
        }
      : {}),
    ...(typeof data.experienceYears === 'number' ? { experienceYears: data.experienceYears } : {}),
    ...(linkedLifecycle ? { linkedAccountLifecycle: linkedLifecycle } : {}),
    courseRosterCount,
    courseDayAssignmentCount,
    futureLessonCommitmentCount: commitments.futureLessonCommitmentCount,
    futureCourseDayAssignmentCount: commitments.futureCourseDayAssignmentCount,
    unlinkBlockedByCommitments: commitments.unlinkBlockedByCommitments,
    activeAvailabilityBlockCount: availability.activeAvailabilityBlockCount,
    deleteBlockedByCommitments: commitments.unlinkBlockedByCommitments,
    ...(deleteBlockedReason ? { deleteBlockedReason } : {}),
    diagnostics: diagnostics.slice(0, 32),
  };
}

async function queryEligibleParticipants(
  firestore: Firestore,
  accountId: AccountId,
  readContext: ReadModelRequestContext
): Promise<AdminEligibleParticipantItem[]> {
  const accountSnapshot = await readContext.account(accountId);
  const account = parseAccount(accountSnapshot.data() as Record<string, unknown> | undefined);
  if (!account || account.lifecycle.status !== 'active') {
    return [];
  }
  const management = await queryActiveManagementForAccount(firestore, accountId, readContext);
  const items: AdminEligibleParticipantItem[] = [];
  for (const item of management) {
    const snapshot = await readContext.participant(item.participantId);
    const participant = parseParticipant(snapshot.data() as Record<string, unknown> | undefined);
    if (!participant || participant.lifecycle.status !== 'active') continue;
    if (participant.management.kind !== 'managed') continue;
    if (participant.management.participantManagementId !== item.participantManagementId) continue;
    items.push({
      participantId: participant.participantId,
      participantManagementId: item.participantManagementId,
      displayName: participant.displayName,
      authority: item.authority,
      revision: participant.revision,
      lifecycle: 'active',
    });
  }
  return items.slice(0, 50);
}

export async function queryAdminIdentityReadModels(
  firestore: Firestore,
  actor: ReadModelAdministratorActor,
  input: QueryAdminIdentityReadModelsInput,
  options: { readonly readContext?: ReadModelRequestContext; readonly readScope?: CanonicalReadScope } = {}
): Promise<QueryAdminIdentityReadModelsResult> {
  const readScope = options.readScope ?? options.readContext?.readScope ?? LIVE_CANONICAL_READ_SCOPE;
  const readContext = options.readContext ?? createReadModelRequestContext(firestore, { readScope });
  const authority = await loadActorAuthority(firestore, actor, readContext);

  if (input.scope === 'admin_account_list') {
    const page = await paginateCollection(firestore, 'users', input, 'displayName', readScope);
    const items = (
      await Promise.all(
        page.docs.map(async (doc) => {
          const accountId = AccountIdSchema.safeParse(doc.id);
          if (!accountId.success) return undefined;
          return buildAccountListItem(
            firestore,
            authority,
            accountId.data,
            doc.data() as Record<string, unknown>,
            readContext
          );
        })
      )
    ).filter((item): item is AdminAccountListItem => item !== undefined);
    const last = page.docs[page.docs.length - 1];
    const result = {
      scope: 'admin_account_list' as const,
      items,
      hasMore: page.hasMore,
      ...(page.hasMore && last
        ? {
            nextCursor: encodeAdminIdentityListCursor({
              documentId: last.id,
              ...(input.search && !input.search.includes('@')
                ? { sortKey: displayNameOf(last.data() as Record<string, unknown>, last.id) }
                : {}),
            }),
          }
        : {}),
    };
    return QueryAdminIdentityReadModelsResultSchema.parse(result);
  }

  if (input.scope === 'admin_account_detail') {
    const snapshot = await readContext.account(input.accountId);
    const accountData = snapshot.data() as Record<string, unknown> | undefined;
    const visible = snapshot.exists && identityDocumentMatchesReadScope(readScope, accountData ?? {});
    const result = {
      scope: 'admin_account_detail' as const,
      ...(visible
        ? {
            item: await buildAccountDetail(
              firestore,
              authority,
              input.accountId,
              accountData as Record<string, unknown>,
              readContext
            ),
          }
        : {}),
    };
    return QueryAdminIdentityReadModelsResultSchema.parse(result);
  }

  if (input.scope === 'admin_participant_list') {
    const page = await paginateCollection(firestore, 'participants', input, 'displayName', readScope);
    const items = (
      await Promise.all(
        page.docs.map(async (doc) => {
          const participant = parseParticipant(doc.data() as Record<string, unknown>);
          if (!participant) return undefined;
          return buildParticipantListItem(firestore, participant, readContext);
        })
      )
    ).filter((item): item is AdminParticipantListItem => item !== undefined);
    const last = page.docs[page.docs.length - 1];
    const result = {
      scope: 'admin_participant_list' as const,
      items,
      hasMore: page.hasMore,
      ...(page.hasMore && last
        ? {
            nextCursor: encodeAdminIdentityListCursor({
              documentId: last.id,
              ...(input.search
                ? { sortKey: displayNameOf(last.data() as Record<string, unknown>, last.id) }
                : {}),
            }),
          }
        : {}),
    };
    return QueryAdminIdentityReadModelsResultSchema.parse(result);
  }

  if (input.scope === 'admin_participant_detail') {
    const snapshot = await readContext.participant(input.participantId);
    const participant = parseParticipant(snapshot.data() as Record<string, unknown> | undefined);
    const result = {
      scope: 'admin_participant_detail' as const,
      ...(participant
        ? { item: await buildParticipantDetail(firestore, participant, readContext) }
        : {}),
    };
    return QueryAdminIdentityReadModelsResultSchema.parse(result);
  }

  if (input.scope === 'admin_instructor_list') {
    const page = await paginateCollection(firestore, 'instructors', input, 'name', readScope);
    const items = (
      await Promise.all(
        page.docs.map(async (doc) => {
          const instructorId = InstructorIdSchema.safeParse(doc.id);
          if (!instructorId.success) return undefined;
          return buildInstructorListItem(
            firestore,
            instructorId.data,
            doc.data() as Record<string, unknown>,
            readContext
          );
        })
      )
    ).filter((item): item is AdminInstructorListItem => item !== undefined);
    const last = page.docs[page.docs.length - 1];
    const result = {
      scope: 'admin_instructor_list' as const,
      items,
      hasMore: page.hasMore,
      ...(page.hasMore && last
        ? {
            nextCursor: encodeAdminIdentityListCursor({
              documentId: last.id,
              ...(input.search ? { sortKey: displayNameOf(last.data() as Record<string, unknown>, last.id) } : {}),
            }),
          }
        : {}),
    };
    return QueryAdminIdentityReadModelsResultSchema.parse(result);
  }

  if (input.scope === 'admin_instructor_detail') {
    const snapshot = await readContext.instructor(input.instructorId);
    const result = {
      scope: 'admin_instructor_detail' as const,
      ...(snapshot.exists
        ? {
            item: await buildInstructorDetail(
              firestore,
              input.instructorId,
              snapshot.data() as Record<string, unknown>,
              readContext
            ),
          }
        : {}),
    };
    return QueryAdminIdentityReadModelsResultSchema.parse(result);
  }

  const items = await queryEligibleParticipants(firestore, input.accountId, readContext);
  return QueryAdminIdentityReadModelsResultSchema.parse({
    scope: 'admin_eligible_participants',
    accountId: input.accountId,
    items,
  });
}
