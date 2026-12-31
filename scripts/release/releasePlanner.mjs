// CA-OPS-01: pure release planner. Compares the observed Production state with the candidate
// and decides the smallest release that makes Production equivalent to the candidate.
// Whenever isolation cannot be proven, the plan widens instead of guessing.
import { createHash } from 'node:crypto';
import transitions from '../productionTransition.cjs';
import { stableStringify } from './functionsFingerprint.mjs';
import { HOSTING_ENVIRONMENT_HELP, SHELL_ENVIRONMENT_HELP } from './releaseEnvironment.mjs';

export const PROJECT = 'ski-school-8f3ca';
export const SITES = [PROJECT, 'carveacademy'];
// Canonical order. Indexes first: dependent code must never run before its index is READY.
// Functions next: the Firebase plan preview runs inside Functions prepare (07H-01).
export const PHASE_ORDER = ['indexes', 'functions', 'firestore', 'storage', 'hosting'];
export const RISK_ORDER = ['NONE', 'STANDARD', 'ELEVATED', 'CRITICAL'];
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const normalizeRules = (text) => sha256(String(text).replace(/\r\n/g, '\n'));

// Paths that cannot change the Hosting artifact. Everything else is treated as relevant.
const HOSTING_IRRELEVANT = [
  /^functions\//,
  /^docs\//,
  /^tests\//,
  /^e2e\//,
  /^\.github\//,
  /^\.cursor\//,
  /^\.claude\//,
  /^\.scratch\//,
  /^\.stitch\//,
  /^graphify-out\//,
  /^firestore\.rules$/,
  /^storage\.rules$/,
  /^firestore\.indexes\.json$/,
  /^playwright\.[^/]+\.ts$/,
  /^vitest\.config\.ts$/,
  /^eslint\.config\.mjs$/,
  /^\.prettier(rc|ignore)[^/]*$/,
  /^[^/]+\.(md|log|txt)$/,
  /^packages\/shared-domain\/[^/]+\.md$/,
];
const HOSTING_TOOLING_RELEVANT = new Set([
  'scripts/hostingBuildInfoPlugin.mjs',
  'scripts/deploymentProvenance.mjs',
]);
export function hostingRelevant(path) {
  if (path.startsWith('scripts/')) return HOSTING_TOOLING_RELEVANT.has(path);
  return !HOSTING_IRRELEVANT.some((pattern) => pattern.test(path));
}
// Data migrations are never executed by the release runner. Their presence needs the owner.
const MIGRATION = [
  /(^|\/)migrations?\//i,
  /migration[^/]*\.(c|m)?(j|t)s$/i,
  /backfill[^/]*\.(c|m)?(j|t)s$/i,
];
export const isMigrationPath = (path) =>
  !/\.test\.|\.emulator\.test\./.test(path) && MIGRATION.some((pattern) => pattern.test(path));

const IAM_KEYS = [
  'runtime',
  'builder',
  'bindings',
  'role',
  'secret',
  'exceptions',
  'initialCreates',
];
const LOCATION_KEYS = ['project', 'number', 'region', 'eventRegion', 'environment'];

export function canonicalIndex(index) {
  const fields = index.fields.map((field) => ({
    fieldPath: field.fieldPath,
    ...(field.order ? { order: field.order } : {}),
    ...(field.arrayConfig ? { arrayConfig: field.arrayConfig } : {}),
  }));
  // Firestore appends an implicit __name__ field (firebase-tools FirestoreApi.processIndex).
  if (fields.at(-1)?.fieldPath !== '__name__') {
    let order = 'ASCENDING';
    for (const field of fields) if (field.order) order = field.order;
    fields.push({ fieldPath: '__name__', order });
  }
  return {
    collectionGroup: index.collectionGroup,
    queryScope: index.queryScope ?? 'COLLECTION',
    fields,
  };
}
export const indexKey = (index) => stableStringify(canonicalIndex(index));
export function collectionGroupOf(name) {
  return name.match(/\/collectionGroups\/([^/]+)\/indexes\//)?.[1] ?? null;
}

export function desiredIndexes(repoIndexes, testOnly) {
  const testKeys = new Set(testOnly.map(indexKey));
  const live = [];
  const excluded = [];
  for (const index of repoIndexes) (testKeys.has(indexKey(index)) ? excluded : live).push(index);
  return {
    live,
    excluded,
    missingTestOnly: testOnly.filter((t) => !repoIndexes.some((i) => indexKey(i) === indexKey(t))),
  };
}

function raise(plan, level, code, detail) {
  plan.riskReasons.push({ level, code, detail });
  if (RISK_ORDER.indexOf(level) > RISK_ORDER.indexOf(plan.risk)) plan.risk = level;
}
function block(plan, code, detail) {
  plan.blocked.push({ code, detail });
}

/**
 * @param snapshot   normalized live state (productionSnapshot.mjs)
 * @param candidate  { sha, manifest, rules: {firestore, storage}, indexes: {repo, testOnly} }
 * @param analysis   { fingerprints(sha), changedPaths(from, to), manifestAt(sha), fileAt(sha, path) }
 * @param options    { scope: 'auto'|'full'|'hosting'|'functions'|'rules'|'indexes',
 *                     functions?: string[], allowIndexDeletion?: string[],
 *                     transition?: string  the one pinned fleet addition (productionTransition.cjs) }
 * @param environment { hosting: string[], shell: string[] } problems of this computer
 *                    (releaseEnvironment.mjs). Omitted when nothing will be deployed from the plan.
 */
export function planRelease({ snapshot, candidate, analysis, environment, options = {} }) {
  const scope = options.scope ?? 'auto';
  const full = scope === 'full';
  const wants = (component) =>
    scope === 'auto' ||
    full ||
    scope === component ||
    (scope === 'rules' && (component === 'firestore' || component === 'storage'));
  const plan = {
    project: PROJECT,
    candidateSha: candidate.sha,
    scope,
    components: {},
    phases: [],
    risk: 'NONE',
    riskReasons: [],
    blocked: [],
    confirmations: [],
    notes: [],
  };
  const manifest = candidate.manifest;
  const ids = Object.keys(manifest.functions);
  const { pending } = transitions;
  const transition = options.transition && options.transition === pending?.id ? pending : null;
  if (options.transition) {
    plan.transition = options.transition;
    if (!transition) block(plan, 'UNKNOWN_TRANSITION', options.transition);
    else {
      if (scope !== 'functions' || options.functions?.length)
        block(plan, 'TRANSITION_SCOPE', 'a transition runs alone, in scope functions');
      const live = pending.creates.filter((id) => snapshot.functions[id]);
      if (live.length) block(plan, 'TRANSITION_STATE', 'already in Production: ' + live.join(', '));
      plan.deferred = [];
    }
  }
  const fingerprintCache = new Map();
  const fingerprints = (sha) => {
    if (!fingerprintCache.has(sha)) fingerprintCache.set(sha, analysis.fingerprints(sha));
    return fingerprintCache.get(sha);
  };

  // ---------- Functions ----------
  const functionsPlan = {
    operations: {},
    reasons: {},
    targets: [],
    deletes: [],
    pinned: [],
    expectedSha: {},
  };
  const liveIds = Object.keys(snapshot.functions);
  const candidateFp = wants('functions') ? fingerprints(candidate.sha) : null;
  for (const id of ids) {
    const live = snapshot.functions[id];
    const type = manifest.functions[id].type;
    let op;
    let reason;
    if (!wants('functions')) {
      // Other scopes never touch Functions: every live Function keeps its own commit.
      if (live) {
        functionsPlan.operations[id] = 'SKIP';
        functionsPlan.reasons[id] = 'not in scope ' + scope;
        functionsPlan.expectedSha[id] = live.sha;
      }
      continue;
    }
    if (!live) {
      op = 'CREATE';
      reason = 'absent in Production';
    } else if (live.allTrafficOnLatestRevision === false) {
      functionsPlan.pinned.push(id);
      op = 'SKIP';
      reason = 'traffic pinned by rollback';
    } else if (full) {
      op = 'PATCH';
      reason = 'full release';
    } else if (live.sha === candidate.sha && live.dirty === false) {
      op = 'SKIP';
      reason = 'already at candidate';
    } else if (!/^[0-9a-f]{40}$/.test(live.sha ?? '') || live.dirty !== false) {
      op = 'PATCH';
      reason = 'unknown live provenance';
    } else {
      const deployed = fingerprints(live.sha);
      const before = deployed?.functions[id];
      const after = candidateFp?.functions[id];
      if (!deployed) [op, reason] = ['PATCH', 'deployed commit unavailable locally'];
      else if (!before?.hash || !after?.hash)
        [op, reason] = ['PATCH', 'isolation unknown: ' + (after?.unknown ?? before?.unknown)];
      else if (before.hash === after.hash)
        [op, reason] = ['SKIP', 'equivalent to ' + live.sha.slice(0, 8)];
      else
        [op, reason] = [
          'PATCH',
          deployed.global !== candidateFp.global ? 'shared build input changed' : 'source changed',
        ];
    }
    if (live?.labelSha && live.sha && live.labelSha !== live.sha)
      plan.notes.push(
        id +
          ': labelled ' +
          live.labelSha.slice(0, 8) +
          ' but runs ' +
          live.sha.slice(0, 8) +
          ', an update did not reach Cloud Run'
      );
    // A transition only creates. Everything else waits for the next ordinary release.
    if (transition && op === 'PATCH') {
      reason = 'deferred by transition (' + reason + ')';
      op = 'SKIP';
      if (live.sha !== candidate.sha) plan.deferred.push(id);
    }
    functionsPlan.operations[id] = op;
    functionsPlan.reasons[id] = reason;
    functionsPlan.expectedSha[id] = op === 'SKIP' ? live?.sha : candidate.sha;
    if (op === 'CREATE' && !transition?.creates.includes(id))
      block(
        plan,
        'GUARD_CREATE_INVOKER',
        id +
          ': new ' +
          type +
          ' Function needs the separately approved post-create invoker transition' +
          (pending?.creates.includes(id)
            ? ' (npm run deploy:functions:prod -- --transition ' + pending.id + ')'
            : ' (07H-01)')
      );
    if (op === 'CREATE' && (manifest.initialCreates ?? []).includes(id))
      block(plan, 'GUARD_INITIAL_CREATE', id + ': initial managed service transition required');
  }
  for (const id of wants('functions') ? liveIds : [])
    if (!Object.hasOwn(manifest.functions, id)) functionsPlan.deletes.push(id);

  // Explicit Function selection may narrow the plan, never widen it or split a shared change.
  if (options.functions?.length) {
    const unknown = options.functions.filter((id) => !ids.includes(id));
    if (unknown.length) block(plan, 'UNKNOWN_FUNCTION', unknown.join(', '));
    const selected = new Set(options.functions);
    const required = ids.filter((id) => functionsPlan.operations[id] !== 'SKIP');
    const dropped = required.filter((id) => !selected.has(id));
    for (const id of options.functions)
      if (functionsPlan.operations[id] === 'SKIP' && !functionsPlan.pinned.includes(id))
        plan.notes.push(id + ': selected but already equivalent, nothing to deploy');
    if (dropped.length) {
      const groups = sharedChangeGroups({
        snapshot,
        candidate,
        analysis,
        fingerprints,
        ids: required,
      });
      const split = groups.find(
        (group) => group.some((id) => selected.has(id)) && group.some((id) => !selected.has(id))
      );
      if (split)
        block(plan, 'SPLIT_SHARED_CHANGE', 'selection splits a shared change: ' + split.join(', '));
      for (const id of dropped) {
        functionsPlan.reasons[id] = 'deferred by selection (' + functionsPlan.reasons[id] + ')';
        if (functionsPlan.operations[id] === 'CREATE')
          block(plan, 'DEFERRED_CREATE', id + ': a new Function cannot be deferred by selection');
        else {
          functionsPlan.operations[id] = 'SKIP';
          functionsPlan.expectedSha[id] = snapshot.functions[id]?.sha;
        }
      }
      plan.notes.push('Deferred by selection: ' + dropped.join(', '));
      plan.deferred = dropped;
    }
  }
  functionsPlan.targets = ids.filter((id) =>
    ['PATCH', 'CREATE'].includes(functionsPlan.operations[id])
  );
  plan.components.functions = functionsPlan;

  // Manifest-level changes compared with every manifest that Production currently runs.
  const liveShas = [...new Set(liveIds.map((id) => snapshot.functions[id].sha).filter(Boolean))];
  for (const sha of wants('functions') ? liveShas : []) {
    const old = analysis.manifestAt(sha);
    if (!old) {
      raise(
        plan,
        'ELEVATED',
        'MANIFEST_UNKNOWN',
        'manifest at ' + sha.slice(0, 8) + ' unavailable'
      );
      continue;
    }
    for (const key of IAM_KEYS)
      if (stableStringify(old[key]) !== stableStringify(manifest[key])) {
        raise(plan, 'CRITICAL', 'IAM', 'identity/IAM manifest key changed: ' + key);
        block(plan, 'IAM_CHANGE', key + ' changes require the separate CA-SEC IAM procedure');
      }
    for (const key of LOCATION_KEYS)
      if (stableStringify(old[key]) !== stableStringify(manifest[key]))
        block(plan, 'LOCATION_CHANGE', key + ' cannot change through a release');
    // Only Functions that run this commit: the profiles of the others are compared with their own.
    const reprofiled = ids.filter((id) => {
      if (!old.functions?.[id] || snapshot.functions[id]?.sha !== sha) return false;
      const before = transitions.profileOf(old, id);
      const after = transitions.profileOf(manifest, id);
      if (stableStringify(before) === stableStringify(after)) return false;
      if (!transitions.isPinnedResize(id, before, after)) return true;
      const { option, from, to } = transitions.resizing;
      if (functionsPlan.operations[id] === 'PATCH')
        raise(plan, 'ELEVATED', 'FUNCTION_CONFIG', id + ' ' + option + ' ' + from + ' -> ' + to);
      return false;
    });
    if (reprofiled.length || old.node !== manifest.node)
      block(
        plan,
        'GUARD_PROFILE_CHANGE',
        (reprofiled.length ? reprofiled.join(', ') + ': ' : '') +
          'runtime profile or Node change: the live gate validates live services against the candidate profile'
      );
    for (const id of ids) {
      const before = old.functions?.[id];
      const after = manifest.functions[id];
      if (!before || snapshot.functions[id]?.sha !== sha) continue;
      if (before.type !== after.type) {
        raise(
          plan,
          'CRITICAL',
          'INCOMPATIBLE',
          id + ' trigger type ' + before.type + ' -> ' + after.type
        );
        block(plan, 'INCOMPATIBLE', id + ' trigger type change requires delete and create');
      } else if (stableStringify(before) !== stableStringify(after)) {
        const managed = after.type === 'scheduler' || after.type === 'eventarc';
        raise(
          plan,
          'ELEVATED',
          managed ? 'MANAGED_INFRA' : 'FUNCTION_CONFIG',
          id + ' manifest entry changed'
        );
        if (managed)
          block(
            plan,
            'GUARD_MANAGED_CHANGE',
            id +
              ': Scheduler/Eventarc definition change is validated against the candidate before deploy; needs a guard transition'
          );
      }
    }
  }
  if (functionsPlan.deletes.length) {
    raise(plan, 'CRITICAL', 'DELETE_FUNCTION', functionsPlan.deletes.join(', '));
    block(
      plan,
      'DELETE_FUNCTION',
      'Function deletion or rename is blocked by the Deploy Guard: ' +
        functionsPlan.deletes.join(', ') +
        (functionsPlan.deletes.every((id) => transitions.retiring?.deletes.includes(id))
          ? ' (npm run deploy:functions:prod:retire -- --transition ' +
            transitions.retiring.id +
            ')'
          : '')
    );
  }
  if (functionsPlan.pinned.length)
    block(
      plan,
      'PINNED_TRAFFIC',
      'traffic pinned by rollback: ' +
        functionsPlan.pinned.join(', ') +
        ' (deploy:prod:rollback -- --release-pins)'
    );
  if (functionsPlan.targets.length) {
    const creates = functionsPlan.targets.filter((id) => functionsPlan.operations[id] === 'CREATE');
    if (creates.length) {
      raise(plan, 'ELEVATED', 'NEW_FUNCTION', creates.join(', '));
      plan.confirmations.push(transition ? transitions.phraseOf(transition) : 'CREATE');
    }
    if (functionsPlan.targets.length > creates.length)
      raise(
        plan,
        'STANDARD',
        'FUNCTIONS_PATCH',
        functionsPlan.targets.filter((id) => !creates.includes(id)).length + ' Function(s)'
      );
    if (
      candidateFp &&
      liveShas.some((sha) => fingerprints(sha) && fingerprints(sha).global !== candidateFp.global)
    )
      raise(
        plan,
        'ELEVATED',
        'DEPENDENCIES',
        'shared build input changed (dependencies, shared-domain, Firebase config)'
      );
    plan.phases.push('functions');
  }

  // ---------- Hosting ----------
  const hosting = { action: 'NONE', reason: 'not requested', live: {} };
  if (wants('hosting')) {
    const builds = snapshot.hosting.builds;
    for (const site of SITES) hosting.live[site] = builds[site]?.commitSha ?? null;
    const primary = builds[PROJECT];
    const secondary = builds.carveacademy;
    const trusted = (b) =>
      b &&
      b.dirty === false &&
      b.environment === 'production' &&
      /^[0-9a-f]{40}$/.test(b.commitSha ?? '');
    const sameBuild = (a, b) =>
      a && b && a.commitSha === b.commitSha && a.buildTimestamp === b.buildTimestamp;
    if (full) [hosting.action, hosting.reason] = ['DEPLOY', 'full release'];
    else if (!trusted(primary))
      [hosting.action, hosting.reason] = ['DEPLOY', 'unknown live build-info'];
    else {
      const changed =
        primary.commitSha === candidate.sha
          ? []
          : analysis.changedPaths(primary.commitSha, candidate.sha);
      const relevant =
        changed === null
          ? null
          : changed.filter(
              (path) =>
                hostingRelevant(path) &&
                // Root package.json scripts are release tooling, not part of the client bundle.
                !(
                  path === 'package.json' &&
                  sameWithoutScripts(analysis, primary.commitSha, candidate.sha)
                )
            );
      if (relevant === null)
        [hosting.action, hosting.reason] = ['DEPLOY', 'live Hosting commit unavailable locally'];
      else if (relevant.length)
        [hosting.action, hosting.reason] = [
          'DEPLOY',
          relevant.length + ' client file(s) changed, e.g. ' + relevant[0],
        ];
      else if (!sameBuild(primary, secondary))
        [hosting.action, hosting.reason] = ['SYNC', 'carveacademy differs from primary'];
      else hosting.reason = 'equivalent client';
    }
    if (hosting.action !== 'NONE') {
      raise(plan, 'STANDARD', 'HOSTING', hosting.action + ': ' + hosting.reason);
      plan.phases.push('hosting');
    }
  }
  plan.components.hosting = hosting;

  // ---------- Rules ----------
  for (const key of ['firestore', 'storage']) {
    const rules = { action: 'NONE', live: snapshot.rules[key]?.ruleset ?? null };
    if (wants(key)) {
      if (full || snapshot.rules[key]?.hash !== candidate.rules[key]) {
        rules.action = 'DEPLOY';
        rules.reason = full ? 'full release' : 'live ruleset differs from ' + key + '.rules';
        raise(plan, 'ELEVATED', 'RULES', key + ' rules');
        plan.phases.push(key);
      }
    }
    plan.components[key] = rules;
  }

  // ---------- Indexes ----------
  const indexes = { create: [], delete: [], unmanagedLive: [], building: [] };
  if (wants('indexes')) {
    const { live: desired, missingTestOnly } = desiredIndexes(
      candidate.indexes.repo,
      candidate.indexes.testOnly
    );
    if (missingTestOnly.length)
      block(
        plan,
        'TEST_INDEX_REGISTRY',
        'testOnlyIndexes.json lists indexes absent from firestore.indexes.json'
      );
    const testKeys = new Set(candidate.indexes.testOnly.map(indexKey));
    const liveByKey = new Map(snapshot.indexes.map((index) => [indexKey(index), index]));
    for (const index of desired)
      if (!liveByKey.has(indexKey(index))) indexes.create.push(canonicalIndex(index));
    const desiredKeys = new Set(desired.map(indexKey));
    for (const index of snapshot.indexes) {
      if (index.state !== 'READY') indexes.building.push(index.name);
      if (!desiredKeys.has(indexKey(index))) {
        if (testKeys.has(indexKey(index))) block(plan, 'TEST_INDEX_IN_PRODUCTION', index.name);
        if ((options.allowIndexDeletion ?? []).includes(index.name))
          indexes.delete.push(index.name);
        else indexes.unmanagedLive.push(index.name);
      }
    }
    for (const name of options.allowIndexDeletion ?? [])
      if (!indexes.delete.includes(name))
        block(plan, 'INDEX_DELETE_NOT_ALLOWED', name + ' is not an unmanaged live index');
    if (indexes.building.length)
      block(plan, 'INDEX_NOT_READY', 'live index not READY: ' + indexes.building.join(', '));
    if (indexes.unmanagedLive.length)
      plan.notes.push(
        'Live indexes absent from the repository are kept (no automatic deletion): ' +
          indexes.unmanagedLive.length
      );
    if (indexes.create.length)
      raise(plan, 'ELEVATED', 'NEW_INDEX', indexes.create.length + ' index(es)');
    if (indexes.delete.length) {
      raise(plan, 'CRITICAL', 'DELETE_INDEX', indexes.delete.join(', '));
      plan.confirmations.push('DELETE ' + indexes.delete.length + ' INDEXES');
    }
    if (indexes.create.length || indexes.delete.length) plan.phases.push('indexes');
    // Single-field overrides are not managed automatically.
    const overrides = stableStringify(candidate.indexes.fieldOverrides ?? []);
    for (const sha of liveShas) {
      const old = analysis.fileAt(sha, 'firestore.indexes.json');
      if (old !== null && stableStringify(JSON.parse(old).fieldOverrides ?? []) !== overrides)
        block(
          plan,
          'FIELD_OVERRIDES',
          'firestore.indexes.json fieldOverrides changed since ' +
            sha.slice(0, 8) +
            '; not managed by the release runner'
        );
    }
  }
  plan.components.indexes = indexes;

  // ---------- Migrations ----------
  const reference = liveShas.length ? liveShas : [];
  const migrations = new Set();
  for (const sha of reference)
    for (const path of analysis.changedPaths(sha, candidate.sha) ?? [])
      if (isMigrationPath(path)) migrations.add(path);
  if (migrations.size) {
    raise(plan, 'CRITICAL', 'MIGRATION', [...migrations].join(', '));
    plan.confirmations.push('MIGRATION');
    plan.notes.push(
      'Data migrations are never run by the release runner. Run them by their own procedure.'
    );
  }

  plan.phases = PHASE_ORDER.filter((phase) => plan.phases.includes(phase));

  // ---------- Local environment ----------
  // The Deploy Guard refuses the same problems after the confirmation. Say so before it.
  if (environment && plan.phases.length) {
    for (const problem of environment.shell) block(plan, 'RELEASE_ENVIRONMENT', problem);
    if (environment.shell.length) plan.notes.push(SHELL_ENVIRONMENT_HELP);
    if (plan.phases.includes('hosting') && environment.hosting.length) {
      for (const problem of environment.hosting) block(plan, 'HOSTING_ENVIRONMENT', problem);
      plan.notes.push(...HOSTING_ENVIRONMENT_HELP);
    }
  }

  if (plan.phases.length) plan.confirmations.unshift('DEPLOY');
  plan.status = plan.blocked.length ? 'BLOCKED' : plan.phases.length ? 'READY' : 'NO_CHANGES';
  return plan;
}

// Groups of Functions that share at least one changed module or a shared build input.
function sharedChangeGroups({ snapshot, candidate, analysis, fingerprints, ids }) {
  const touched = new Map();
  for (const id of ids) {
    const live = snapshot.functions[id];
    const fp = fingerprints(candidate.sha);
    if (!live?.sha || !fp?.functions[id]?.files) {
      touched.set(id, new Set(['*']));
      continue;
    }
    const deployed = fingerprints(live.sha);
    if (!deployed || deployed.global !== fp.global) {
      touched.set(id, new Set(['*']));
      continue;
    }
    const changed = new Set(analysis.changedPaths(live.sha, candidate.sha) ?? ['*']);
    touched.set(id, new Set(fp.functions[id].files.filter((file) => changed.has(file))));
    if (changed.has('*') || changed.has('functions/src/index.ts'))
      touched.get(id).add('functions/src/index.ts');
  }
  const groups = [];
  for (const id of ids) {
    const mine = touched.get(id);
    const joined = groups.filter((group) =>
      group.some((other) => {
        const theirs = touched.get(other);
        return mine.has('*') || theirs.has('*') || [...mine].some((file) => theirs.has(file));
      })
    );
    const merged = [id, ...joined.flat()];
    for (const group of joined) groups.splice(groups.indexOf(group), 1);
    groups.push(merged);
  }
  return groups;
}

function sameWithoutScripts(analysis, from, to) {
  const strip = (raw) => {
    if (raw === null) return null;
    const { scripts: _scripts, ...rest } = JSON.parse(raw);
    return stableStringify(rest);
  };
  const before = strip(analysis.fileAt(from, 'package.json'));
  return before !== null && before === strip(analysis.fileAt(to, 'package.json'));
}

export function planDigest(plan) {
  const { notes: _notes, ...material } = plan;
  return sha256(stableStringify(material));
}

export function renderPlan(plan) {
  const lines = [];
  const fn = plan.components.functions;
  lines.push('CA-OPS-01 release plan · ' + plan.project + ' · candidate ' + plan.candidateSha);
  lines.push(
    'Status: ' +
      plan.status +
      ' · risk ' +
      plan.risk +
      ' · phases ' +
      (plan.phases.join(' -> ') || 'none')
  );
  if (fn) {
    const by = (op) => Object.keys(fn.operations).filter((id) => fn.operations[id] === op);
    lines.push(
      'Functions: PATCH ' +
        by('PATCH').length +
        ', CREATE ' +
        by('CREATE').length +
        ', SKIP ' +
        by('SKIP').length
    );
    for (const id of fn.targets)
      lines.push('  ' + fn.operations[id] + ' ' + id + ' — ' + fn.reasons[id]);
  }
  const h = plan.components.hosting;
  if (h) lines.push('Hosting: ' + h.action + ' — ' + h.reason);
  for (const key of ['firestore', 'storage'])
    if (plan.components[key]) lines.push(key + ' rules: ' + plan.components[key].action);
  const ix = plan.components.indexes;
  if (ix)
    lines.push(
      'Indexes: create ' +
        ix.create.length +
        ', delete ' +
        ix.delete.length +
        ', unmanaged live kept ' +
        ix.unmanagedLive.length
    );
  for (const r of plan.riskReasons) lines.push('  [' + r.level + '] ' + r.code + ': ' + r.detail);
  for (const b of plan.blocked) lines.push('BLOCKED ' + b.code + ': ' + b.detail);
  for (const n of plan.notes) lines.push('Note: ' + n);
  if (plan.status === 'READY')
    lines.push('Confirmations required: ' + plan.confirmations.join(' + '));
  return lines.join('\n');
}
