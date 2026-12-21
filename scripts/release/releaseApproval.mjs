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
    functions[id] = { revision: live.revision, sha: live.sha };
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
export function appendJournal(dir, event) {
  appendFileSync(
    join(dir, 'journal.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n'
  );
}
export function readJournal(dir) {
  const path = join(dir, 'journal.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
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
  const state = { approvals: [], verified: [], result: null, plan: null, observedAfter: {} };
  for (const event of events) {
    if (event.type === 'plan') state.plan = event.plan;
    if (event.type === 'approved') state.approvals.push(event);
    if (event.type === 'phase-verified') {
      state.verified.push(event.phase);
      state.observedAfter[event.phase] = event.observed ?? null;
    }
    if (event.type === 'result') state.result = event;
  }
  state.approval = state.approvals.at(-1) ?? null;
  return state;
}
