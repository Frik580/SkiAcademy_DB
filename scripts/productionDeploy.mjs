// CA-OPS-01 — Production release entry point.
//
//   deploy:prod              planned release of everything that differs from Production
//   deploy:prod:plan         read-only plan (no Production writes)
//   deploy:prod:full         every managed component
//   deploy:prod:complete     resume an interrupted release from its journal
//   deploy:prod:rollback     managed rollback of a journaled release
//   deploy:hosting:prod | deploy:functions:prod | deploy:rules:prod | deploy:indexes:prod
//
// The runner observes Production, plans, collects evidence, asks the owner once and then
// drives the existing Deploy Guard (runRelease 'release:prod') with a bundle it wrote itself.
// With CARVE_PRODUCTION_APPROVAL set, the legacy external-approval release runs unchanged.
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMMIT_SHA_PATTERN, readGitProvenanceInputs, runGit } from './deploymentProvenance.mjs';
import {
  createGitTreeReader,
  computeFunctionFingerprints,
} from './release/functionsFingerprint.mjs';
import {
  PROJECT,
  SITES,
  indexKey,
  normalizeRules,
  planDigest,
  planRelease,
  renderPlan,
} from './release/releasePlanner.mjs';
import {
  SMOKE_ORIGINS,
  collectSnapshot,
  fetchBuildInfo,
  productionWriter,
} from './release/productionSnapshot.mjs';
import {
  candidateReview,
  compatibility,
  iamEvidence,
  isolation,
  rollbackReadiness,
  transitionOrder,
} from './release/releaseEvidence.mjs';
import {
  appendJournal,
  buildApproval,
  confirmOwner,
  createRelease,
  findRelease,
  markLatest,
  journalState,
  readJournal,
  releaseHome,
  writeBundle,
} from './release/releaseApproval.mjs';
import transitions from './productionTransition.cjs';
import { createIndexApplier } from './release/releaseIndexes.mjs';
import {
  describe,
  executeRollback,
  planPinRelease,
  planRollback,
  verifyRollback,
} from './release/releaseRollback.mjs';
import {
  OBSERVATION_MINUTES,
  logQuery,
  observe,
  smoke,
  verifyAgainstApproval,
} from './release/releaseObservation.mjs';
import testOnlyIndexes from './release/testOnlyIndexes.json' with { type: 'json' };

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const MANIFEST = 'scripts/productionIdentity.json';
export const COMMANDS = {
  plan: { scope: 'auto', readOnly: true },
  release: { scope: 'auto', legacy: 'hosting:prod' },
  full: { scope: 'full', legacy: 'full:prod' },
  hosting: { scope: 'hosting', legacy: 'hosting:prod' },
  functions: { scope: 'functions', legacy: 'functions:prod' },
  rules: { scope: 'rules', legacy: 'rules:prod' },
  indexes: { scope: 'indexes' },
  complete: { legacy: 'completion:prod' },
  rollback: {},
};

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, functions: [], allowIndexDeletion: [], observe: null };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = () => {
      const next = rest[++i];
      if (next === undefined || next.startsWith('--')) throw new Error('missing value for ' + flag);
      return next;
    };
    if (flag === '--function')
      options.functions.push(
        ...value()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
    else if (flag === '--allow-index-deletion')
      options.allowIndexDeletion.push(
        ...value()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
    else if (flag === '--observe') options.observe = Number(value());
    else if (flag === '--release') options.release = value();
    else if (flag === '--release-home') options.home = value();
    else if (flag === '--scope') options.scope = value();
    else if (flag === '--transition') options.transition = value();
    else if (flag === '--release-pins') options.releasePins = true;
    else if (flag === '--json') options.json = true;
    else throw new Error('unknown option ' + flag);
  }
  if (!Object.hasOwn(COMMANDS, command)) throw new Error('unknown command ' + command);
  if (options.functions.length && !['functions', 'plan'].includes(command))
    throw new Error('--function is only valid for deploy:functions:prod');
  if (
    options.allowIndexDeletion.length &&
    !['indexes', 'plan', 'release', 'full'].includes(command)
  )
    throw new Error('--allow-index-deletion is not valid for ' + command);
  if (options.observe !== null && !(Number.isFinite(options.observe) && options.observe >= 0))
    throw new Error('--observe expects minutes >= 0');
  if (options.transition && !['functions', 'plan'].includes(command))
    throw new Error('--transition is only valid for deploy:functions:prod');
  if (options.scope && command !== 'plan')
    throw new Error('--scope is only valid for deploy:prod:plan');
  return options;
}

// ---------- defaults wired to the real world ----------
async function defaultReader() {
  const { productionReader } = await import('./productionRelease.mjs');
  return productionReader();
}
async function defaultRunRelease(key, options) {
  const { runRelease } = await import('./deploymentRelease.mjs');
  return runRelease(key, options);
}
function defaultSpawn(command, env) {
  return spawnSync(command, { stdio: 'inherit', shell: true, env: { ...env, CARVE_RELEASE: '1' } });
}
export function defaultDeps() {
  const cwd = process.cwd();
  return {
    env: process.env,
    log: (line) => console.log(line),
    error: (line) => console.error(line),
    reader: defaultReader,
    writer: productionWriter,
    tree: createGitTreeReader(cwd),
    checkout: () => ({
      ...readGitProvenanceInputs(cwd),
      origin: runGit(cwd, ['remote', 'get-url', 'origin']),
    }),
    readFile: (path) => readFileSync(join(cwd, path)),
    runRelease: defaultRunRelease,
    confirm: confirmOwner,
    spawn: defaultSpawn,
    fetchImpl: fetch,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    collectSnapshot,
    candidateReviewOptions: {},
  };
}

// ---------- candidate and analysis ----------
export function buildCandidate(deps, sha) {
  const indexes = JSON.parse(deps.readFile('firestore.indexes.json'));
  return {
    sha,
    manifest: JSON.parse(deps.readFile(MANIFEST)),
    rules: {
      firestore: normalizeRules(deps.readFile('firestore.rules')),
      storage: normalizeRules(deps.readFile('storage.rules')),
    },
    indexes: {
      repo: indexes.indexes,
      testOnly: testOnlyIndexes.indexes,
      fieldOverrides: indexes.fieldOverrides ?? [],
    },
  };
}

export function buildAnalysis(tree, ids) {
  const cache = new Map();
  const fileAt = (sha, path) => {
    if (!tree.hasCommit(sha)) return null;
    const oid = tree.tree(sha).get(path);
    return oid ? tree.blobs([oid]).get(oid) : null;
  };
  return {
    fingerprints(sha) {
      if (!tree.hasCommit(sha)) return null;
      if (!cache.has(sha)) cache.set(sha, computeFunctionFingerprints({ reader: tree, sha, ids }));
      return cache.get(sha);
    },
    changedPaths: (from, to) =>
      tree.hasCommit(from) && tree.hasCommit(to) ? tree.diff(from, to) : null,
    manifestAt: (sha) => {
      const raw = fileAt(sha, MANIFEST);
      return raw ? JSON.parse(raw) : null;
    },
    fileAt,
  };
}

function localPreconditions(deps) {
  const local = deps.checkout();
  if (!COMMIT_SHA_PATTERN.test(local.gitHead ?? '')) throw new Error('cannot resolve HEAD');
  if (local.gitStatus !== '')
    throw new Error('dirty checkout: commit or stash changes before a Production release');
  return local;
}

function withLock(home, fn) {
  mkdirSync(home, { recursive: true });
  const path = join(home, 'release.lock');
  let fd;
  try {
    fd = openSync(path, 'wx');
  } catch {
    // A lock left by a killed process (Ctrl+C, closed terminal) is stale once its pid is gone.
    const pid = Number(readFileSync(path, 'utf8'));
    let alive = false;
    try {
      alive = Number.isInteger(pid) && pid > 0 && process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (alive) throw new Error('another Production release (pid ' + pid + ') holds ' + path);
    unlinkSync(path);
    fd = openSync(path, 'wx');
  }
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  return Promise.resolve()
    .then(fn)
    .finally(() => existsSync(path) && unlinkSync(path));
}

// ---------- planning ----------
async function observeAndPlan(
  deps,
  { scope, functions = [], allowIndexDeletion = [], transition }
) {
  const local = localPreconditions(deps);
  const sha = local.gitHead;
  const candidate = buildCandidate(deps, sha);
  const ids = Object.keys(candidate.manifest.functions);
  const analysis = deps.analysis ?? buildAnalysis(deps.tree, ids);
  const reader = await deps.reader();
  const snapshot = await deps.collectSnapshot(reader, { fetchImpl: deps.fetchImpl });
  const plan = planRelease({
    snapshot,
    candidate,
    analysis,
    options: { scope, functions, allowIndexDeletion, transition },
  });
  return { local, sha, candidate, analysis, reader, snapshot, plan };
}

async function collectEvidence(deps, { plan, snapshot, reader, analysis, local }) {
  const records = {
    candidateReview: await candidateReview({
      sha: plan.candidateSha,
      checkout: local,
      ...deps.candidateReviewOptions,
    }),
    compatibility: compatibility(plan),
    transitionOrder: transitionOrder(plan),
    rollback: await rollbackReadiness({ reader, plan, snapshot }),
  };
  if (plan.phases.includes('functions')) {
    const iam = await iamEvidence(reader);
    if (iam.projectIamEtag !== snapshot.projectIamEtag)
      throw new Error('project IAM changed during planning');
    records.iam = {
      method: 'automated-iam-check',
      principal: iam.principal,
      bindings: iam.bindings,
      effective: iam.effective,
      manifestHash: sha256(JSON.stringify(JSON.parse(deps.readFile(MANIFEST)))),
      verified: iam.checks,
      projectIamEtag: iam.projectIamEtag,
    };
    const fn = plan.components.functions;
    if (fn.targets.some((id) => fn.operations[id] === 'CREATE'))
      records.newFunctionsRollback = {
        strategy:
          'No automatic rollback for a new Function. Removal needs a separately approved procedure; the Deploy Guard blocks deletion.',
        ...(plan.transition
          ? {
              transition: plan.transition,
              publication: await transitions.requirePublicationOff(reader.get, (ok, message) => {
                if (!ok) throw new Error(message);
              }),
            }
          : {}),
        acknowledgedBy: 'CREATE confirmation',
        functions: fn.targets.filter((id) => fn.operations[id] === 'CREATE'),
      };
    records.isolation = isolation(plan, snapshot, (s) => analysis.fingerprints(s));
  }
  return records;
}

function summarize(deps, title, fields) {
  deps.log('');
  deps.log('=== ' + title + ' ===');
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined) deps.log(key.padEnd(14) + ' ' + value);
}

// ---------- execution ----------
async function execute(
  deps,
  ctx,
  { home, observeMinutes, confirmation, expiresAt, continuationOf, scope, options }
) {
  const { plan, snapshot, candidate } = ctx;
  const release = createRelease(home, plan.candidateSha, new Date(deps.now()));
  const journal = (event) => appendJournal(release.dir, event);
  journal({
    type: 'plan',
    plan,
    options: {
      scope,
      functions: options.functions,
      allowIndexDeletion: options.allowIndexDeletion,
      transition: options.transition,
    },
    continuationOf,
  });
  const records = await collectEvidence(deps, ctx);
  if (!confirmation) {
    deps.log('');
    deps.log('Evidence (automated, read-only): ' + Object.keys(records).join(', '));
    deps.log('Plan digest ' + planDigest(plan) + ' · approval valid 60 min after confirmation');
    confirmation = await deps.confirm({ phrases: plan.confirmations, env: deps.env });
  }
  const approval = buildApproval({
    plan,
    snapshot,
    confirmation,
    now: deps.now(),
    expiresAt,
    continuationOf,
    readRules: (path) => deps.readFile(path),
  });
  const bundle = writeBundle(release.dir, approval, records);
  journal({ type: 'approved', approval, path: bundle.path, digest: bundle.digest });
  markLatest(home, release.id);
  deps.log('Approval ' + bundle.path + ' · sha256 ' + bundle.digest);

  const env = {
    ...deps.env,
    NODE_USE_SYSTEM_CA: '1',
    FUNCTIONS_DISCOVERY_TIMEOUT: deps.env.FUNCTIONS_DISCOVERY_TIMEOUT ?? '30',
    CARVE_PRODUCTION_APPROVAL: bundle.path,
    CARVE_APPROVAL_SHA256: bundle.digest,
  };
  const releaseStart = new Date(deps.now()).toISOString();
  const outcome = await deps.runRelease('release:prod', {
    env,
    onEvent: journal,
    production: {
      ...(deps.production ?? {}),
      applyIndexes:
        deps.production?.applyIndexes ??
        createIndexApplier({
          writer: deps.writer(),
          sleep: deps.sleep,
          now: deps.now,
          log: deps.log,
        }),
      syncVerify: async (a, { primaryOnly }) => {
        const wanted = a.hostingBuild;
        for (const site of primaryOnly ? [PROJECT] : SITES) {
          const origin =
            site === PROJECT ? 'https://ski-school-8f3ca.web.app' : 'https://carveacademy.web.app';
          const build = await fetchBuildInfo(origin, deps.fetchImpl);
          if (
            build?.commitSha !== wanted.commitSha ||
            build.buildTimestamp !== wanted.buildTimestamp
          )
            return { exitCode: 1 };
        }
        return { exitCode: 0 };
      },
    },
  });
  if (outcome.exitCode !== 0 || !outcome.verified) {
    journal({ type: 'result', status: outcome.report?.status ?? 'FAILED', report: outcome.report });
    summarize(deps, 'CA-OPS-01 release ' + release.id, {
      Status: outcome.report?.status ?? 'FAILED',
      Phase: outcome.report?.failedPhase,
      Reason: outcome.report?.reason,
      Completed: outcome.report?.completed?.join(', '),
      Journal: release.dir,
      Next: 'npm run deploy:prod:plan; then deploy:prod:complete to resume or deploy:prod:rollback',
    });
    return { exitCode: outcome.exitCode || 1, release, status: outcome.report?.status ?? 'FAILED' };
  }

  // ---------- post-deploy verification ----------
  const after = await deps.collectSnapshot(await deps.reader(), { fetchImpl: deps.fetchImpl });
  const problems = verifyAgainstApproval({ snapshot: after, approval, candidate });
  if (['auto', 'full'].includes(scope)) {
    const replan = planRelease({
      snapshot: after,
      candidate,
      analysis: ctx.analysis,
      options: { scope: 'auto' },
    });
    if (replan.status !== 'NO_CHANGES')
      problems.push('Production still differs from candidate: ' + replan.phases.join(', '));
  }
  const smokeResults = await smoke(SMOKE_ORIGINS, deps.fetchImpl);
  for (const s of smokeResults) if (!s.ok) problems.push('smoke ' + s.origin + ' ' + s.status);
  const minutes = observeMinutes ?? OBSERVATION_MINUTES[plan.risk];
  const fn = plan.components.functions;
  const services = (fn?.targets ?? []).map((id) => id.toLowerCase());
  const observation =
    problems.length || !minutes
      ? { status: minutes ? 'NOT RUN' : 'SKIPPED', newErrors: [] }
      : await observe({
          query: logQuery(deps.writer()),
          services,
          releaseStart,
          minutes,
          sleep: deps.sleep,
          now: deps.now,
          log: deps.log,
        });
  const status = problems.length
    ? 'POST_VERIFICATION_FAILED'
    : observation.status === 'FAIL'
      ? 'OBSERVATION_FAILED'
      : 'DEPLOYED_AND_VERIFIED';
  journal({
    type: 'result',
    status,
    problems,
    smoke: smokeResults,
    observation,
    report: outcome.report,
  });
  summarize(deps, 'CA-OPS-01 release ' + release.id, {
    Status: status,
    Candidate: plan.candidateSha,
    Risk: plan.risk,
    Phases: plan.phases.join(' -> '),
    Functions: fn?.targets.length
      ? fn.targets.length +
        ' deployed, ' +
        (Object.keys(fn.operations).length - fn.targets.length) +
        ' unchanged'
      : undefined,
    Hosting:
      plan.components.hosting?.action !== 'NONE' ? plan.components.hosting.action : undefined,
    Indexes: plan.components.indexes?.create.length
      ? plan.components.indexes.create.length + ' created READY'
      : undefined,
    Verification: problems.length ? problems.join('; ') : 'live state matches approval',
    Smoke: smokeResults.map((s) => s.origin.replace('https://', '') + ' ' + s.status).join(', '),
    Observation:
      observation.status +
      (minutes ? ' (' + minutes + ' min)' : '') +
      (observation.newErrors.length ? ': ' + observation.newErrors.join(' / ') : ''),
    Journal: release.dir,
    Next:
      status === 'DEPLOYED_AND_VERIFIED'
        ? undefined
        : 'Investigate; npm run deploy:prod:rollback reverts this release',
  });
  return { exitCode: status === 'DEPLOYED_AND_VERIFIED' ? 0 : 1, release, status };
}

// ---------- commands ----------
async function commandPlan(deps, options, home) {
  const ctx = await observeAndPlan(deps, {
    scope: options.scope ?? (options.transition ? 'functions' : 'auto'),
    functions: options.functions,
    allowIndexDeletion: options.allowIndexDeletion,
    transition: options.transition,
  });
  deps.log(options.json ? JSON.stringify(ctx.plan, null, 2) : renderPlan(ctx.plan));
  const dir = join(home, 'plans');
  mkdirSync(dir, { recursive: true });
  const file = join(
    dir,
    new Date(deps.now()).toISOString().replace(/[:.]/g, '-') + '-' + ctx.sha.slice(0, 8) + '.json'
  );
  writeFileSync(file, JSON.stringify({ plan: ctx.plan, snapshot: ctx.snapshot }, null, 2));
  deps.log('Read-only. Plan saved to ' + file);
  return { exitCode: ctx.plan.status === 'BLOCKED' ? 3 : 0, plan: ctx.plan };
}

async function commandRelease(deps, options, home) {
  const scope = COMMANDS[options.command].scope;
  const ctx = await observeAndPlan(deps, {
    scope,
    functions: options.functions,
    allowIndexDeletion: options.allowIndexDeletion,
    transition: options.transition,
  });
  deps.log(renderPlan(ctx.plan));
  if (ctx.plan.status === 'NO_CHANGES') {
    deps.log(
      'NO_CHANGES: Production is equivalent to ' +
        ctx.sha +
        ' for scope ' +
        scope +
        '. Nothing deployed.'
    );
    return { exitCode: 0, status: 'NO_CHANGES', plan: ctx.plan };
  }
  if (ctx.plan.status === 'BLOCKED') {
    deps.error('BLOCKED: nothing deployed. Resolve the blockers above.');
    return { exitCode: 3, status: 'BLOCKED', plan: ctx.plan };
  }
  return execute(deps, ctx, { home, observeMinutes: options.observe, scope, options });
}

// Live value must be the baseline, or what this release produces. Anything else is drift.
export function journalDrift({ approval, snapshot, candidate }) {
  const drift = [];
  for (const [id, base] of Object.entries(approval.baseline.functions)) {
    const live = snapshot.functions[id];
    if (!live) drift.push(id + ' disappeared');
    else if (live.revision !== base.revision && live.sha !== approval.sha)
      drift.push(id + ' changed outside the release');
  }
  for (const id of Object.keys(snapshot.functions))
    if (!approval.baseline.functions[id] && approval.operations?.[id] !== 'CREATE')
      drift.push(id + ' appeared outside the release');
  const wantedHosting =
    approval.hostingMode === 'sync' ? approval.hostingBuild?.commitSha : approval.sha;
  for (const site of SITES) {
    const live = snapshot.hosting.versions[site];
    if (
      live !== approval.baseline.hosting[site] &&
      snapshot.hosting.builds[site]?.commitSha !== wantedHosting
    )
      drift.push('Hosting ' + site + ' changed outside the release');
  }
  for (const key of ['firestore', 'storage'])
    if (
      snapshot.rules[key].ruleset !== approval.baseline.rules[key] &&
      snapshot.rules[key].hash !== candidate.rules[key]
    )
      drift.push(key + ' rules changed outside the release');
  const allowed = new Set((approval.indexDelta ?? []).map(indexKey));
  for (const index of snapshot.indexes)
    if (!approval.baseline.indexes.includes(index.name) && !allowed.has(indexKey(index)))
      drift.push('index ' + index.name + ' appeared outside the release');
  for (const name of approval.baseline.indexes)
    if (
      !snapshot.indexes.some((i) => i.name === name) &&
      !(approval.indexDeletes ?? []).includes(name)
    )
      drift.push('index ' + name + ' removed outside the release');
  return drift;
}

// Merges a release with the releases it continued: earliest baseline, union of changes.
export function chainApproval(home, found) {
  const chain = [];
  const seen = new Set();
  for (let current = found; current && !seen.has(current.id);) {
    seen.add(current.id);
    const state = journalState(readJournal(current.dir));
    if (!state.approval) break;
    chain.unshift(state.approval.approval);
    const previous = state.approval.approval.continuationOf;
    current = previous ? findRelease(home, previous) : null;
  }
  const [first, ...rest] = chain;
  const merged = structuredClone(first);
  for (const next of rest) {
    for (const [id, op] of Object.entries(next.operations ?? {}))
      if (op !== 'SKIP') merged.operations[id] = op;
    merged.functionTargets = [
      ...new Set([...(merged.functionTargets ?? []), ...(next.functionTargets ?? [])]),
    ];
    merged.sites = [...new Set([...(merged.sites ?? []), ...(next.sites ?? [])])];
    merged.phases = [...new Set([...(merged.phases ?? []), ...(next.phases ?? [])])];
    merged.indexDelta = [...(merged.indexDelta ?? []), ...(next.indexDelta ?? [])];
  }
  return merged;
}

export function withinOriginal(remaining, original) {
  const fnBefore = original.components.functions?.targets ?? [];
  const keys = (plan) => (plan.components.indexes?.create ?? []).map(indexKey);
  return (
    remaining.phases.every((p) => original.phases.includes(p)) &&
    (remaining.components.functions?.targets ?? []).every((id) => fnBefore.includes(id)) &&
    keys(remaining).every((k) => keys(original).includes(k)) &&
    (remaining.components.indexes?.delete ?? []).every((n) =>
      (original.components.indexes?.delete ?? []).includes(n)
    ) &&
    remaining.confirmations.every((c) => original.confirmations.includes(c))
  );
}

async function commandComplete(deps, options, home) {
  const found = findRelease(home, options.release);
  if (!found) throw new Error('no journaled release to complete');
  const state = journalState(readJournal(found.dir));
  if (state.result?.status === 'DEPLOYED_AND_VERIFIED') {
    deps.log('Release ' + found.id + ' is already DEPLOYED_AND_VERIFIED. Nothing to complete.');
    return { exitCode: 0, status: 'NOTHING_TO_COMPLETE' };
  }
  if (!state.approval)
    throw new Error('release ' + found.id + ' was never approved; run npm run deploy:prod');
  const original = state.approval.approval;
  const bytes = readFileSync(state.approval.path);
  if (sha256(bytes) !== state.approval.digest) throw new Error('approval record changed on disk');
  const scope = state.plan?.scope && state.plan.scope !== 'auto' ? state.plan.scope : 'auto';
  const planOptions = readJournal(found.dir).find((e) => e.type === 'plan')?.options ?? { scope };
  const ctx = await observeAndPlan(deps, {
    scope: planOptions.scope,
    functions: planOptions.functions,
    allowIndexDeletion: planOptions.allowIndexDeletion,
    transition: planOptions.transition,
  });
  if (ctx.sha !== original.sha)
    throw new Error(
      'checkout is ' +
        ctx.sha +
        ', the interrupted release is ' +
        original.sha +
        '; check it out or start a new release'
    );
  const drift = journalDrift({
    approval: original,
    snapshot: ctx.snapshot,
    candidate: ctx.candidate,
  });
  if (drift.length) {
    appendJournal(found.dir, { type: 'complete-refused', drift });
    deps.error(
      'DRIFT: Production changed outside the release. Nothing deployed.\n  ' + drift.join('\n  ')
    );
    return { exitCode: 4, status: 'DRIFT', drift };
  }
  deps.log('Remaining work after ' + found.id + ':');
  deps.log(renderPlan(ctx.plan));
  if (ctx.plan.status === 'BLOCKED') return { exitCode: 3, status: 'BLOCKED' };
  if (ctx.plan.status === 'NO_CHANGES') {
    appendJournal(found.dir, {
      type: 'result',
      status: 'DEPLOYED_AND_VERIFIED',
      completedBy: 'complete (no remaining work)',
    });
    deps.log('Production already matches the candidate. Release marked DEPLOYED_AND_VERIFIED.');
    return { exitCode: 0, status: 'DEPLOYED_AND_VERIFIED' };
  }
  const fresh = Date.parse(original.expiresAt) > deps.now() + 5 * 60000;
  const subset = withinOriginal(ctx.plan, state.plan);
  let confirmation;
  let expiresAt;
  if (fresh && subset) {
    confirmation = { ...original.confirmation, reusedFrom: found.id };
    expiresAt = original.expiresAt;
    deps.log(
      'Owner confirmation of ' +
        found.id +
        ' covers the remaining work (valid until ' +
        expiresAt +
        ').'
    );
  } else {
    deps.log(
      subset
        ? 'The approval of ' + found.id + ' expired. A new confirmation is required.'
        : 'The remaining plan exceeds the confirmed plan. A new confirmation is required.'
    );
  }
  return execute(deps, ctx, {
    home,
    observeMinutes: options.observe,
    confirmation,
    expiresAt,
    continuationOf: found.id,
    scope: planOptions.scope,
    options: planOptions,
  });
}

async function commandRollback(deps, options, home) {
  const reader = await deps.reader();
  const snapshot = await deps.collectSnapshot(reader, { fetchImpl: deps.fetchImpl });
  let actions;
  let kept = [];
  let found = null;
  if (options.releasePins) actions = planPinRelease(snapshot);
  else {
    found = findRelease(home, options.release);
    if (!found) throw new Error('no journaled release to roll back');
    const state = journalState(readJournal(found.dir));
    if (!state.approval)
      throw new Error('release ' + found.id + ' has no approval; nothing it could have changed');
    // A completed continuation chain is rolled back to the baseline of its first release.
    ({ actions, kept } = planRollback({ approval: chainApproval(home, found), snapshot }));
  }
  deps.log((options.releasePins ? 'Release traffic pins' : 'Rollback of ' + found.id) + ':');
  for (const action of actions) deps.log('  ' + describe(action));
  for (const item of kept) deps.log('  kept: ' + item);
  if (!actions.length) {
    deps.log('Nothing to roll back: Production already equals the baseline.');
    return { exitCode: 0, status: 'NOTHING_TO_ROLL_BACK' };
  }
  deps.log(
    'Firebase has no atomic rollback: surfaces revert one by one (Hosting, Functions, Rules). Data is not restored.'
  );
  const phrase = options.releasePins ? 'RELEASE PINS' : 'ROLLBACK';
  const confirmation = await deps.confirm({ phrases: [phrase], env: deps.env });
  // Pin operations get their own journal and never become the `latest` release.
  const dir =
    found?.dir ??
    createRelease(
      home,
      runGit(process.cwd(), ['rev-parse', 'HEAD']) ?? '0'.repeat(40),
      new Date(deps.now()),
      'pins'
    ).dir;
  appendJournal(dir, { type: 'rollback-start', actions, confirmation });
  let executed = [];
  let failure = null;
  try {
    executed = await executeRollback({
      actions,
      writer: deps.writer(),
      reader,
      spawn: deps.spawn,
      env: deps.env,
      log: deps.log,
    });
  } catch (error) {
    failure = error.message;
    executed = error.done ?? [];
  }
  let pending = actions;
  for (const delay of [0, 10000, 20000, 30000, 60000]) {
    if (delay) await deps.sleep(delay);
    const now = await deps.collectSnapshot(await deps.reader(), { fetchImpl: deps.fetchImpl });
    pending = await verifyRollback({ actions: executed, reader, snapshot: now });
    if (!pending.length) break;
  }
  const status =
    !failure && !pending.length && executed.length === actions.length
      ? 'ROLLBACK_VERIFIED'
      : 'ROLLBACK_INCOMPLETE';
  appendJournal(dir, { type: 'rollback-result', status, failure, pending, executed });
  summarize(deps, 'CA-OPS-01 rollback', {
    Status: status,
    Reverted: executed.map(describe).join('; ') || 'none',
    Pending: pending.map(describe).join('; ') || undefined,
    Failure: failure ?? undefined,
    Journal: dir,
    Note:
      !options.releasePins && actions.some((a) => a.kind === 'function')
        ? 'Rolled-back Functions are traffic-pinned. The next release is blocked for them until deploy:prod:rollback -- --release-pins.'
        : undefined,
  });
  return { exitCode: status === 'ROLLBACK_VERIFIED' ? 0 : 1, status };
}

export async function main(argv, deps = defaultDeps()) {
  const options = parseArgs(argv);
  const home = releaseHome(options.home);
  const command = COMMANDS[options.command];
  if (deps.env.CARVE_PRODUCTION_APPROVAL || deps.env.CARVE_APPROVAL_SHA256) {
    // Legacy: an externally prepared approval bundle keeps its original command semantics.
    if (!command.legacy)
      throw new Error(
        'deploy:prod:' +
          options.command +
          ' has no legacy external-approval mode; unset CARVE_PRODUCTION_APPROVAL'
      );
    deps.error(
      'CARVE_PRODUCTION_APPROVAL is set: running the legacy external-approval release ' +
        command.legacy +
        '.'
    );
    const outcome = await deps.runRelease(command.legacy, { env: deps.env });
    if (outcome.report) deps.error(JSON.stringify(outcome.report));
    return { exitCode: outcome.exitCode ?? 1, legacy: command.legacy };
  }
  if (command.readOnly) return commandPlan(deps, options, home);
  return withLock(home, () => {
    if (options.command === 'complete') return commandComplete(deps, options, home);
    if (options.command === 'rollback') return commandRollback(deps, options, home);
    return commandRelease(deps, options, home);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((result) => {
      process.exitCode = result.exitCode ?? 1;
    })
    .catch((error) => {
      console.error('CA-OPS-01: ' + error.message);
      process.exitCode = 1;
    });
}
