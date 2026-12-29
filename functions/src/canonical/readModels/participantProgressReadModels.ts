import { FieldPath } from 'firebase-admin/firestore';
import { type ReadModelAdministratorActor } from '@ski-academy/shared-domain';
import {
  AccountIdSchema,
  InstructorIdSchema,
  ParticipantManagementSchema,
  emptyParticipantProgressReadModel,
  evaluateInstructorParticipantAccess,
  evaluateParticipantManagementAccess,
  instructorRelationshipIdFromPair,
  participantBlockIdFromDirection,
  timestampFromDate,
  type AccountId,
  type InstructorId,
  type Participant,
  type ParticipantBlock,
  type ParticipantId,
  type ParticipantManagement,
  type ParticipantProgressReadModel,
  type QueryParticipantProgressReadModelsInput,
  type QueryParticipantProgressReadModelsResult,
  ParticipantProgressReadModelSchema,
  isLiveCanonicalRecord,
} from '@ski-academy/shared-domain';
import type { Firestore } from 'firebase-admin/firestore';
import { loadInstructorProgressReadBookingScopedEvidence } from '../progress/participantProgressAuthorization';
import { buildParticipantAccessTopology } from '../participantAccess/participantAccessAuthorization';
import {
  instructorRelationshipPath,
  parseAccount,
  parseInstructorRelationship,
  parseParticipant,
  parseParticipantBlock,
  parseParticipantManagement,
  participantBlockPath,
} from '../participantAccess/participantAccessStore';
import { parseParticipantProgress } from '../progress/participantProgressStore';
import { loadParticipantManagementsOf } from './participantManagementReadSupport';
import {
  createReadModelRequestContext,
  type ReadModelRequestContext,
} from './readModelRequestContext';
import { parseIfLive } from './readModelScope';

/** Participants whose Bookings are searched for access evidence at the same time. */
const PROGRESS_EVIDENCE_BATCH_SIZE = 10;

function toReadModel(
  participantId: ParticipantId,
  data: Record<string, unknown> | undefined
): ParticipantProgressReadModel {
  if (!isLiveCanonicalRecord(data ?? {})) {
    return emptyParticipantProgressReadModel(participantId);
  }
  const progress = parseParticipantProgress(data);
  if (!progress || progress.participantId !== participantId) {
    return emptyParticipantProgressReadModel(participantId);
  }
  return ParticipantProgressReadModelSchema.parse({
    participantId: progress.participantId,
    level: progress.level,
    ...(progress.levelState ? { levelState: progress.levelState } : {}),
    skillScores: progress.skillScores,
    skillComments: progress.skillComments,
    ...(progress.skillCommentAttribution
      ? { skillCommentAttribution: progress.skillCommentAttribution }
      : {}),
    ...(progress.dailyProgress ? { dailyProgress: progress.dailyProgress } : {}),
    revision: progress.revision,
    updatedAt: progress.updatedAt,
    ...(progress.updatedBy ? { updatedBy: progress.updatedBy } : {}),
  });
}

async function loadProgressDocs(
  firestore: Firestore,
  participantIds: readonly ParticipantId[]
): Promise<Map<string, Record<string, unknown> | undefined>> {
  const byId = new Map<string, Record<string, unknown> | undefined>();
  if (participantIds.length === 0) return byId;
  const snapshots = await firestore.getAll(
    ...participantIds.map((participantId) =>
      firestore.collection('participant_progress').doc(participantId)
    )
  );
  snapshots.forEach((snapshot, index) => {
    const participantId = participantIds[index]!;
    byId.set(
      participantId,
      snapshot.exists ? (snapshot.data() as Record<string, unknown>) : undefined
    );
  });
  return byId;
}

async function loadActiveManagements(
  accountId: AccountId,
  readContext: ReadModelRequestContext
): Promise<readonly ParticipantManagement[]> {
  const accountSnap = await readContext.account(accountId);
  const account = parseAccount(accountSnap.data() as Record<string, unknown> | undefined);
  if (!account || account.lifecycle.status !== 'active') {
    return [];
  }

  const managementSnap = await readContext.managementPageForAccount(accountId);
  return managementSnap.docs.flatMap((doc) => {
    const parsed = ParticipantManagementSchema.safeParse(doc.data());
    return parsed.success && parsed.data.status === 'active' && parsed.data.accountId === accountId
      ? [parsed.data]
      : [];
  });
}

async function assertManagedAccess(
  firestore: Firestore,
  readContext: ReadModelRequestContext,
  accountId: AccountId,
  participantIds: readonly ParticipantId[]
): Promise<void> {
  if (participantIds.length === 0) return;
  const accountSnap = await readContext.account(accountId);
  const account = parseAccount(accountSnap.data() as Record<string, unknown> | undefined);
  if (!account || account.lifecycle.status !== 'active') {
    throw Object.assign(new Error('This action is not permitted.'), { code: 'permission-denied' });
  }

  const participantSnaps = await firestore.getAll(
    ...participantIds.map((participantId) =>
      firestore.collection('participants').doc(participantId)
    )
  );
  await loadParticipantManagementsOf(readContext, participantSnaps);

  for (let index = 0; index < participantIds.length; index += 1) {
    const participant = parseParticipant(
      participantSnaps[index]?.data() as Record<string, unknown> | undefined
    );
    if (!participant || participant.management.kind !== 'managed') {
      throw Object.assign(new Error('This action is not permitted.'), {
        code: 'permission-denied',
      });
    }
    const managementSnap = await readContext.participantManagement(
      participant.management.participantManagementId
    );
    const management = parseParticipantManagement(
      managementSnap.data() as Record<string, unknown> | undefined
    );
    if (!management || management.status !== 'active') {
      throw Object.assign(new Error('This action is not permitted.'), {
        code: 'permission-denied',
      });
    }
    const topology = buildParticipantAccessTopology({
      account,
      participant,
      management,
    });
    const access = evaluateParticipantManagementAccess(topology, {
      accountId,
      participantId: participant.participantId,
    });
    if (!access.allowed) {
      throw Object.assign(new Error('This action is not permitted.'), {
        code: 'permission-denied',
      });
    }
  }
}

/**
 * Which of the given Participants the instructor may see. Access records are read
 * in one batch, each Participant is still decided on its own records only.
 */
async function loadInstructorProgressAccess(
  firestore: Firestore,
  instructorId: InstructorId,
  participants: readonly Participant[],
  at: ReturnType<typeof timestampFromDate>
): Promise<ReadonlySet<ParticipantId>> {
  const allowed = new Set<ParticipantId>();
  if (participants.length === 0) return allowed;
  const candidates = participants.map((participant) => {
    const pair = { participantId: participant.participantId, instructorId };
    return {
      participant,
      relationship: firestore.doc(
        instructorRelationshipPath(instructorRelationshipIdFromPair(pair))
      ),
      blocks: (['participant_manager', 'instructor'] as const).map((createdByKind) =>
        firestore.doc(
          participantBlockPath(participantBlockIdFromDirection({ ...pair, createdByKind }))
        )
      ),
      management:
        participant.management.kind === 'managed'
          ? firestore
              .collection('participant_management')
              .doc(participant.management.participantManagementId)
          : undefined,
    };
  });
  const refs = candidates.flatMap(({ relationship, blocks, management }) => [
    relationship,
    ...blocks,
    ...(management ? [management] : []),
  ]);
  const snapshots = await firestore.getAll(...refs);
  const dataByRef = new Map(refs.map((ref, index) => [ref, snapshots[index]?.data()]));

  const decide = async (candidate: (typeof candidates)[number]): Promise<boolean> => {
    const { participant, relationship, blocks, management } = candidate;
    const topology = buildParticipantAccessTopology({
      participant,
      management: management
        ? parseIfLive(dataByRef.get(management), parseParticipantManagement)
        : undefined,
      instructorRelationship: parseIfLive(dataByRef.get(relationship), parseInstructorRelationship),
      additionalBlocks: blocks
        .map((ref) => parseIfLive(dataByRef.get(ref), parseParticipantBlock))
        .filter((block): block is ParticipantBlock => block !== undefined),
    });
    const request = { instructorId, participantId: participant.participantId, at };
    const byRelationship = evaluateInstructorParticipantAccess(topology, {
      ...request,
      bookingScopedEvidence: [],
    });
    if (byRelationship.allowed) return true;
    const bookingScopedEvidence = await loadInstructorProgressReadBookingScopedEvidence(
      firestore,
      request
    );
    return evaluateInstructorParticipantAccess(topology, { ...request, bookingScopedEvidence })
      .allowed;
  };
  for (let offset = 0; offset < candidates.length; offset += PROGRESS_EVIDENCE_BATCH_SIZE) {
    const batch = candidates.slice(offset, offset + PROGRESS_EVIDENCE_BATCH_SIZE);
    const decisions = await Promise.all(batch.map(decide));
    batch.forEach(({ participant }, index) => {
      if (decisions[index]) allowed.add(participant.participantId);
    });
  }
  return allowed;
}

export async function instructorHasProgressAccess(
  firestore: Firestore,
  instructorId: InstructorId,
  participant: Participant,
  at: ReturnType<typeof timestampFromDate>
): Promise<boolean> {
  const allowed = await loadInstructorProgressAccess(firestore, instructorId, [participant], at);
  return allowed.has(participant.participantId);
}

export class ParticipantProgressReadDeniedError extends Error {
  constructor() {
    super('This action is not permitted.');
    this.name = 'ParticipantProgressReadDeniedError';
  }
}

export async function queryParticipantProgressReadModels(
  firestore: Firestore,
  input: QueryParticipantProgressReadModelsInput,
  options: Readonly<{
    accountId: AccountId;
    instructorId?: InstructorId;
    administratorActor?: ReadModelAdministratorActor;
    now?: () => Date;
    readContext?: ReadModelRequestContext;
  }>
): Promise<QueryParticipantProgressReadModelsResult> {
  if (input.scope === 'admin') {
    if (
      options.administratorActor?.kind !== 'administrator' ||
      options.administratorActor.accountId !== options.accountId
    )
      throw new ParticipantProgressReadDeniedError();
    let ids = input.participantIds;
    let pendingDocs: Map<string, Record<string, unknown> | undefined> | undefined;
    let nextCursor: ParticipantId | undefined;
    if (!ids) {
      let query = firestore
        .collection('participant_progress')
        .where('dataScope', '==', 'live')
        .where('levelState.request.status', '==', 'pending')
        .orderBy(FieldPath.documentId());
      if (input.cursor) query = query.startAfter(input.cursor);
      const page = await query.limit(21).get();
      ids = page.docs.slice(0, 20).map((doc) => doc.id as ParticipantId);
      pendingDocs = new Map(page.docs.slice(0, 20).map((doc) => [doc.id, doc.data()]));
      if (page.docs.length > 20) nextCursor = ids[ids.length - 1];
    }
    const docs = pendingDocs ?? (await loadProgressDocs(firestore, ids));
    if (ids.length === 0) return { scope: 'admin', items: [] };
    const people = await firestore.getAll(...ids.map((id) => firestore.doc(`participants/${id}`)));
    const models = ids.map((id) => toReadModel(id, docs.get(id)));
    const instructorIds = [
      ...new Set(
        models.flatMap((item) =>
          item.levelState?.request ? [item.levelState.request.instructorId] : []
        )
      ),
    ];
    const coaches = instructorIds.length
      ? await firestore.getAll(...instructorIds.map((id) => firestore.doc(`instructors/${id}`)))
      : [];
    const coachNames = new Map(
      coaches.map((doc, i) => [
        instructorIds[i],
        typeof doc.data()?.name === 'string' ? (doc.data()!.name as string) : undefined,
      ])
    );
    const items = models.flatMap((item, index) => {
      const person = parseIfLive(people[index]?.data(), parseParticipant);
      if (!person) return [];
      const instructorName = item.levelState?.request
        ? coachNames.get(item.levelState.request.instructorId)
        : undefined;
      return [
        {
          ...item,
          participantName: person.displayName,
          ...(person.avatarUrl ? { participantAvatar: person.avatarUrl } : {}),
          ...(instructorName ? { instructorName } : {}),
        },
      ];
    });
    return { scope: 'admin', items, ...(nextCursor ? { nextCursor } : {}) };
  }
  if (input.scope === 'managed') {
    const readContext = options.readContext ?? createReadModelRequestContext(firestore);
    const managements = await loadActiveManagements(options.accountId, readContext);
    const managedIds = managements.map((management) => management.participantId);
    const requested = input.participantIds ?? [...managedIds];
    const uniqueRequested = [...new Set(requested)];
    const managedSet = new Set(managedIds);
    if (uniqueRequested.some((participantId) => !managedSet.has(participantId))) {
      throw new ParticipantProgressReadDeniedError();
    }
    // Every id is already managed by the Account; nothing is returned before the access is confirmed.
    const [docs] = await Promise.all([
      loadProgressDocs(firestore, uniqueRequested),
      readContext.loadParticipantManagements(
        managements
          .filter((management) => uniqueRequested.includes(management.participantId))
          .map((management) => management.participantManagementId)
      ),
      assertManagedAccess(firestore, readContext, options.accountId, uniqueRequested),
    ]);
    return {
      scope: 'managed',
      items: uniqueRequested.map((participantId) =>
        toReadModel(participantId, docs.get(participantId))
      ),
    };
  }

  const instructorId = options.instructorId;
  if (!instructorId) {
    throw new ParticipantProgressReadDeniedError();
  }
  const uniqueRequested = [...new Set(input.participantIds)];
  const participantSnaps = await firestore.getAll(
    ...uniqueRequested.map((participantId) =>
      firestore.collection('participants').doc(participantId)
    )
  );
  const at = timestampFromDate(options.now?.() ?? new Date());
  const participants = participantSnaps.flatMap((snapshot) => {
    const participant = parseIfLive(snapshot.data(), parseParticipant);
    return participant?.lifecycle.status === 'active' ? [participant] : [];
  });
  const allowed = await loadInstructorProgressAccess(firestore, instructorId, participants, at);
  const authorized = participants
    .map((participant) => participant.participantId)
    .filter((participantId) => allowed.has(participantId));
  if (authorized.length === 0) {
    throw new ParticipantProgressReadDeniedError();
  }
  const docs = await loadProgressDocs(firestore, authorized);
  return {
    scope: 'instructor',
    items: authorized.map((participantId) => toReadModel(participantId, docs.get(participantId))),
  };
}

export function parseProgressReadAccountId(authUid: string | undefined): AccountId | undefined {
  const parsed = AccountIdSchema.safeParse(authUid);
  return parsed.success ? parsed.data : undefined;
}

export function parseProgressReadInstructorId(value: string | undefined): InstructorId | undefined {
  const parsed = InstructorIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
