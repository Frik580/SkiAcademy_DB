// CA-OPS-01: approval bundle, owner confirmation and release journal.
//
// The bundle has exactly the format the Deploy Guard already verifies (readApproval,
// validatePlan, the Functions child): approval.json plus one evidence file per kind, each bound
// to project, sha, scope, phases and baseline hash, and every digest checked. What changes is
// who writes it: the runner, from real reads, after the owner typed the confirmation in an
// interactive terminal. The digest is passed to the guard in-process, never by hand.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import manifest from '../productionIdentity.json' with { type: 'json' };
import transitions from '../productionTransition.cjs';
import { PROJECT, SITES, planDigest } from './releasePlanner.mjs';

const require = (await import('node:module')).createRequire(import.meta.url);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const APPROVAL_TTL_MS = 3600000;
const serviceIdentity = () => require('../productionServiceIdentity.cjs');

export function releaseHome(override) {
  return override ?? join(homedir(), '.carve-release', PROJECT);
}

// ---------- Owner confirmation ----------
// Only a person at an interactive terminal can confirm. Agents and CI have no TTY; known agent
// environments are refused explicitly so that an agent cannot authorize its own release.
const AGENT_MARKERS = ['CI', 'CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT', 'GITHUB_ACTIONS'];
export function confirmationChannel(env, input, output) {
  const marker = AGENT_MARKERS.find((key) => env[key]);
  if (marker)
    return {
      ok: false,
      reason: 'owner confirmation is refused in an automated environment (' + marker + ')',
    };
  if (!input.isTTY || !output.isTTY)
    return { ok: false, reason: 'owner confirmation needs an interactive terminal' };
  return { ok: true };
}

export async function confirmOwner({
  phrases,
  env = process.env,
  input = process.stdin,
  output = process.stdout,
  ask,
}) {
  const channel = confirmationChannel(env, input, output);
  if (!ask && !channel.ok) throw new Error(channel.reason);
  const rl = ask ? null : createInterface({ input, output });
  try {
    for (const phrase of phrases) {
      const answer = ask
        ? await ask(phrase)
        : await rl.question('Type ' + phrase + ' to confirm: ');
      if (answer.trim() !== phrase) throw new Error('confirmation not given (' + phrase + ')');
    }
  } finally {
    rl?.close();
  }
  return {
    phrases: [...phrases],
    confirmedAt: new Date().toISOString(),
    channel: ask ? 'injected' : 'tty',
  };
}

// ---------- Approval ----------
export function buildBaseline(snapshot, plan) {
  const functions = {};
  for (const [id, live] of Object.entries(snapshot.functions))
    functions[id] = {
      revision: live.revision,
      sha: live.sha,
      // Only after a refused update: the label of the Function names a commit it does not run.
      ...(live.labelSha && live.labelSha !== live.sha ? { labelSha: live.labelSha } : {}),
    };
  return {
    serviceAgentUniqueIds: {},
    projectIamEtag: snapshot.projectIamEtag,
    functions,
    rules: { firestore: snapshot.rules.firestore.ruleset, storage: snapshot.rules.storage.ruleset },
    hosting: { ...snapshot.hosting.versions },
    indexes: snapshot.indexes.map((index) => index.name).sort(),
    planDigest: planDigest(plan),
  };
}

export function buildApproval({
  plan,
  snapshot,
  confirmation,
  now = Date.now(),
  expiresAt,
  continuationOf,
  readRules = (p) => readFileSync(p),
}) {
  const fn = plan.components.functions;
  const phases = plan.phases;
  const hasFunctions = phases.includes('functions');
  const baseline = buildBaseline(snapshot, plan);
  const ids = Object.keys(manifest.functions);
  const operations = hasFunctions
    ? Object.fromEntries(ids.map((id) => [id, fn.operations[id]]))
    : {};
  const approval = {
    environment: 'production',
    project: PROJECT,
    projectNumber: manifest.number,
    sha: plan.candidateSha,
    mode: 'normal',
    scope: 'release',
    phases,
    operations,
    functionTargets: hasFunctions ? ids.filter((id) => operations[id] !== 'SKIP') : [],
    ...(plan.transition ? { transition: transitions.approvalOf(transitions.pending) } : {}),
    ...(hasFunctions && plan.deferred?.length ? { deferredFunctions: [...plan.deferred] } : {}),
    managed: hasFunctions
      ? Object.fromEntries(
          ids
            .filter((id) => manifest.functions[id].type !== 'http' && operations[id] !== 'SKIP')
            .map((id) => [id, manifest.functions[id].type + ':' + operations[id]])
        )
      : {},
    baseline,
    sites: phases.includes('hosting') ? [...SITES] : [],
    ...(phases.includes('hosting')
      ? { hostingMode: plan.components.hosting.action === 'SYNC' ? 'sync' : 'deploy' }
      : {}),
    ...(phases.includes('hosting') && plan.components.hosting.action === 'SYNC'
      ? { hostingBuild: snapshot.hosting.builds[PROJECT] }
      : {}),
    ruleHashes: Object.fromEntries(
      phases
        .filter((p) => p === 'firestore' || p === 'storage')
        .map((p) => [p, sha256(readRules(p + '.rules'))])
    ),
    indexDelta: plan.components.indexes?.create ?? [],
    ...(plan.components.indexes?.delete.length
      ? { indexDeletes: [...plan.components.indexes.delete] }
      : {}),
    manifestHash: sha256(JSON.stringify(manifest)),
    issuedAt: new Date(now).toISOString(),
    expiresAt: expiresAt ?? new Date(now + APPROVAL_TTL_MS).toISOString(),
    risk: plan.risk,
    planDigest: baseline.planDigest,
    confirmation,
    ...(continuationOf ? { continuationOf } : {}),
    generator: 'CA-OPS-01 scripts/productionDeploy.mjs',
  };
  if (hasFunctions) {
    approval.serviceIdentityOperations = [...serviceIdentity().operations];
    approval.serviceIdentityWithoutHistoricalUniqueId = ['pubsub', 'eventarc'].map(
      (s) => `service-${manifest.number}@gcp-sa-${s}.iam.gserviceaccount.com`
    );
  }
  return approval;
}

export function requiredEvidence(approval) {
  const keys = ['compatibility', 'rollback', 'candidateReview', 'transitionOrder'];
  if (approval.phases.includes('functions')) keys.push('iam');
  if (Object.values(approval.operations).includes('CREATE')) keys.push('newFunctionsRollback');
  if (
    Object.keys(approval.operations).some(
      (id) =>
        approval.operations[id] === 'SKIP' && approval.baseline.functions[id]?.sha !== approval.sha
    )
  )
    keys.push('isolation');
  return keys;
}

// Writes evidence files, binds their digests into the approval and writes approval.json.
export function writeBundle(dir, approval, records) {
  mkdirSync(dir, { recursive: true });
  const baselineHash = sha256(JSON.stringify(approval.baseline));
  approval.evidence = {};
  for (const kind of requiredEvidence(approval)) {
    const body = records[kind];
    if (!body) throw new Error('missing evidence ' + kind);
    const { status = 'PASS', ...rest } = body;
    const record = {
      kind,
      project: PROJECT,
      sha: approval.sha,
      scope: approval.scope,
      phases: approval.phases,
      baselineHash,
      status,
      generatedAt: new Date().toISOString(),
      ...rest,
    };
    const bytes = JSON.stringify(record, null, 2) + '\n';
    writeFileSync(join(dir, kind + '.json'), bytes);
    approval.evidence[kind] = { status, digest: sha256(bytes) };
    if (kind === 'iam')
      Object.assign(approval.evidence.iam, {
        method: record.method,
        principal: record.principal,
        bindings: record.bindings,
        effective: record.effective,
      });
  }
  const bytes = JSON.stringify(approval, null, 2) + '\n';
  const path = join(dir, 'approval.json');
  writeFileSync(path, bytes);
  return { path, digest: sha256(bytes) };
}

// ---------- Journal ----------
// A release directory becomes `latest` only once it is approved (markLatest). Releases that
// stopped before approval and pin operations never hide an interrupted approved release.
export function createRelease(root, sha, now = new Date(), kind = 'releases') {
  // Every journal gets its own directory: a continuation started in the same second as the
  // release it continues must not append into (and point back at) that release.
  for (let t = now.getTime(); ; t += 1000) {
    const id =
      new Date(t)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d+Z$/, 'Z') +
      '-' +
      sha.slice(0, 8);
    const dir = join(root, kind, id);
    if (existsSync(dir)) continue;
    mkdirSync(dir, { recursive: true });
    return { id, dir };
  }
}
export function markLatest(root, id) {
  writeFileSync(join(root, 'latest'), id + '\n');
}
// Append-only and flushed. A process killed in the middle of a write leaves a torn last line:
// the next entry starts on its own line and the torn one is read as `corrupt`, proving nothing.
export function appendJournal(dir, event) {
  const path = join(dir, 'journal.jsonl');
  const torn = existsSync(path) && !/(^|\n)$/.test(readFileSync(path, 'utf8'));
  appendFileSync(
    path,
    (torn ? '\n' : '') + JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n',
    { flush: true }
  );
}
export function readJournal(dir) {
  const path = join(dir, 'journal.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { type: 'corrupt' };
      }
    });
}
export function findRelease(root, id) {
  const name =
    id ??
    (existsSync(join(root, 'latest')) ? readFileSync(join(root, 'latest'), 'utf8').trim() : null);
  if (!name || !/^[0-9TZ]+-[0-9a-f]{8}$/.test(name)) return null;
  const dir = join(root, 'releases', name);
  return existsSync(dir) ? { id: name, dir } : null;
}
export function listReleases(root) {
  const base = join(root, 'releases');
  return existsSync(base) ? readdirSync(base).sort() : [];
}

// Derives what a journal proves: last approval, verified phases and the final result.
export function journalState(events) {
  const state = {
    approvals: [],
    started: [],
    verified: [],
    result: null,
    plan: null,
    observedAfter: {},
    live: null,
    verifiedAt: null,
    releaseStart: null,
    rollback: null,
  };
  for (const event of events) {
    if (event.type === 'plan') state.plan = event.plan;
    if (event.type === 'approved') state.approvals.push(event);
    if (event.type === 'release-start') state.releaseStart = event.at;
    if (event.type === 'phase-start') state.started.push(event.phase);
    if (event.type === 'phase-verified') {
      state.verified.push(event.phase);
      state.live = event.report ?? state.live;
      state.verifiedAt = event.at;
      state.observedAfter[event.phase] = event.observed ?? null;
    }
    if (event.type === 'result') state.result = event;
    if (event.type === 'rollback-start') state.rollback = 'ROLLBACK_INCOMPLETE';
    if (event.type === 'rollback-result') state.rollback = event.status;
  }
  state.approval = state.approvals.at(-1) ?? null;
  return state;
}

// An approved release without a final result was cut off: closed terminal, power loss, killed
// process. Nothing can write the result in that case, so the journal has to show it.
export function releaseCondition(dir) {
  const state = journalState(readJournal(dir));
  if (state.rollback) return state.rollback;
  if (state.result?.status === 'DEPLOYED_AND_VERIFIED') return state.result.status;
  if (acceptedAsIs(dir)) return 'MANUALLY_ACCEPTED';
  if (state.result) return state.result.status;
  return state.approval ? 'INTERRUPTED' : 'NOT_APPROVED';
}

// ---------- Manual acceptance ----------
// Acceptance that happened outside the runner is recorded next to the journal, never in it. The
// record binds the journal by digest, names its sources and is not a runner result.
const ACCEPTANCE = /^manual-acceptance-[0-9TZ]+\.json$/;
export function listAcceptances(dir) {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => ACCEPTANCE.test(name))
        .sort()
    : [];
}
// An acceptance speaks only for the journal it was made for.
function acceptedAsIs(dir) {
  const files = listAcceptances(dir);
  if (!files.length) return false;
  const digest = sha256(readFileSync(join(dir, 'journal.jsonl')));
  return files.some((name) => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8')).journalSha256 === digest;
    } catch {
      return false; // a damaged record accepts nothing and must not stop a release
    }
  });
}
export function acceptanceBlockers(dir) {
  const state = journalState(readJournal(dir));
  if (!state.approval) return ['the release was never approved'];
  const blockers = [];
  const { phases } = state.approval.approval;
  const open = phases.filter((phase) => !state.verified.includes(phase));
  if (open.length) blockers.push('phases without guard verification: ' + open.join(', '));
  if (state.rollback) blockers.push('the release was rolled back: ' + state.rollback);
  const status = state.result?.status;
  if (status && !['OBSERVATION_INCOMPLETE', 'POST_VERIFICATION_INCOMPLETE'].includes(status))
    blockers.push('the journal already has the result ' + status);
  return blockers;
}
export function writeAcceptance({ id, dir }, { sources, confirmation, now = new Date() }) {
  const { approval } = journalState(readJournal(dir)).approval;
  const at = now.toISOString();
  const file = 'manual-acceptance-' + at.replace(/[-:]|\.\d+/g, '') + '.json';
  const record = {
    kind: 'manual-acceptance',
    status: 'MANUALLY_ACCEPTED',
    release: id,
    project: PROJECT,
    sha: approval.sha,
    phases: approval.phases,
    recordedAt: at,
    runnerObservation: 'NOT RECORDED',
    journalSha256: sha256(readFileSync(join(dir, 'journal.jsonl'))),
    sources,
    confirmation,
  };
  // Never overwrites an earlier record.
  writeFileSync(join(dir, file), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  return { path: join(dir, file), record };
}
