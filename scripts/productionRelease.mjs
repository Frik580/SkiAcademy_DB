import { dirname, join } from 'node:path';
import { loadEnv } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isDeepStrictEqual as equal } from 'node:util';
import {
  COMMIT_SHA_PATTERN,
  renderFunctionsProvenanceModule,
  readGitProvenanceInputs,
  runGit,
  parseHostingBuildInfo,
} from './deploymentProvenance.mjs';
import guard from './productionFunctions.cjs';
import initial from './productionInitial.cjs';
import transitions from './productionTransition.cjs';
import {
  residualIamStatus,
  validateInitialIamApproval,
  validateInitialIamEvidence,
  verifyInitialIamBaseline,
} from './productionInitialIam.mjs';
import manifest from './productionIdentity.json' with { type: 'json' };
import testOnlyIndexes from './release/testOnlyIndexes.json' with { type: 'json' };
import {
  PHASE_ORDER,
  canonicalIndex,
  desiredIndexes,
  indexKey,
} from './release/releasePlanner.mjs';
import {
  hostingEnvironmentProblems,
  shellEnvironmentProblems,
} from './release/releaseEnvironment.mjs';

const require = createRequire(import.meta.url);
const { check, nameOf, checkJob } = guard;
const { project, number, functions, region, runtime, builder } = manifest;
const ids = Object.keys(functions);
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const exactKeys = (obj, keys) => equal(Object.keys(obj ?? {}).sort(), [...keys].sort());
const revisionLabel = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const sites = [project, 'carveacademy'];
const rules = {
  firestore: 'cloud.firestore',
  storage: 'firebase.storage/ski-school-8f3ca.firebasestorage.app',
};
const resources = {
  hosting: ['hosting'],
  functions: ['functions'],
  rules: ['firestore'],
  full: ['functions', 'firestore', 'storage', 'hosting'],
  // Finishes an accepted partial full release: Functions stay as deployed, never redeployed.
  completion: ['firestore', 'storage', 'hosting'],
  // CA-OPS-01: a planned release. Phases are the owner-confirmed subset, in canonical order.
  release: PHASE_ORDER,
};
// A SKIP whose live commit differs from the release commit needs proven source isolation.
const foreignSkips = (a) =>
  Object.keys(a.operations ?? {}).filter(
    (id) => a.operations[id] === 'SKIP' && a.baseline?.functions?.[id]?.sha !== a.sha
  );
export const expectedFunctionSha = (a, id) =>
  a.operations?.[id] === 'SKIP' ? a.baseline.functions[id].sha : a.sha;
// A completion checkout may differ from the deployed Functions SHA only in release tooling.
const completionTooling = /^(scripts|tests|docs)\//;

export function readApproval(env) {
  check(
    env.CARVE_PRODUCTION_APPROVAL && env.CARVE_APPROVAL_SHA256,
    'missing external approval or digest'
  );
  const bytes = readFileSync(env.CARVE_PRODUCTION_APPROVAL);
  check(hash(bytes) === env.CARVE_APPROVAL_SHA256, 'approval digest mismatch');
  const approval = JSON.parse(bytes);
  // The owner supplies the digest separately. Require the referenced evidence on disk too.
  const keys = ['compatibility', 'rollback', 'candidateReview', 'transitionOrder'];
  if (approval.phases?.includes('functions')) keys.push('iam');
  if (Object.values(approval.operations ?? {}).includes('CREATE'))
    keys.push('newFunctionsRollback');
  if (approval.mode === 'initial') keys.push('initialInfrastructure');
  if (foreignSkips(approval).length) keys.push('isolation');
  for (const key of keys) {
    const proof = approval.evidence?.[key];
    const file = readFileSync(join(dirname(env.CARVE_PRODUCTION_APPROVAL), key + '.json'));
    check(hash(file) === proof?.digest, 'wrong evidence digest ' + key);
    const record = JSON.parse(file);
    const residualIam = key === 'iam' && proof.status === residualIamStatus;
    check(
      record.project === project &&
        record.sha === approval.sha &&
        record.scope === approval.scope &&
        record.status === (residualIam ? residualIamStatus : 'PASS') &&
        record.kind === key &&
        equal(record.phases, approval.phases) &&
        record.baselineHash === hash(JSON.stringify(approval.baseline)),
      'unbound evidence ' + key
    );
    if (key === 'iam') {
      check(
        record.manifestHash === approval.manifestHash &&
          record.principal === proof.principal &&
          record.method === proof.method &&
          record.bindings === 'PASS' &&
          record.effective === (residualIam ? residualIamStatus : 'PASS'),
        'incomplete IAM evidence'
      );
      if (residualIam) validateInitialIamEvidence(approval, record);
      else
        check(
          proof.acceptedRisks === undefined &&
            record.acceptedRisks === undefined &&
            record.checks === undefined,
          'unexpected residual IAM evidence in PASS approval'
        );
    }
    if (key === 'isolation')
      check(
        equal(Object.keys(record.functions ?? {}).sort(), foreignSkips(approval).sort()) &&
          Object.entries(record.functions).every(
            ([id, f]) =>
              f.liveSha === approval.baseline.functions[id].sha &&
              /^[a-f0-9]{64}$/.test(f.fingerprint ?? '') &&
              /^[a-f0-9]{64}$/.test(f.candidateFingerprint ?? '') &&
              (f.fingerprint === f.candidateFingerprint ||
                (f.deferred === true && (approval.deferredFunctions ?? []).includes(id)))
          ),
        'unbound isolation evidence'
      );
    if (key === 'initialInfrastructure')
      check(
        record.manifestHash === approval.manifestHash &&
          equal(record.identityMigration, approval.identityMigration) &&
          equal(record.managed, approval.managed) &&
          equal(record.invokers, approval.invokers),
        'unbound initial infrastructure evidence'
      );
  }
  return approval;
}

// Exactly what `vite build --mode production` reads: .env files, then the shell on top of them.
export const loadHostingEnvironment = (cwd = process.cwd()) => loadEnv('production', cwd, 'VITE_');

export function checkout(env) {
  const cwd = process.cwd();
  return {
    ...readGitProvenanceInputs(cwd),
    origin: runGit(cwd, ['remote', 'get-url', 'origin']),
    vite: loadHostingEnvironment(cwd),
    rc: json('.firebaserc'),
    config: json('firebase.json'),
    env,
    changedSince: (from) =>
      // Renames must list both paths, or moving runtime code into scripts/ would pass.
      runGit(cwd, ['diff', '--name-only', '--no-renames', from + '..HEAD'])
        .split('\n')
        .filter(Boolean),
    fileAt: (rev, path) => runGit(cwd, ['show', rev + ':' + path]),
  };
}

function checkCompletionCheckout(a, local) {
  check(
    a.mode === 'normal' && COMMIT_SHA_PATTERN.test(a.functionsSha ?? ''),
    'completion requires normal mode and the deployed Functions SHA'
  );
  if (a.functionsSha === a.sha) return;
  const changed = local.changedSince(a.functionsSha);
  const outside = changed.filter((p) => !completionTooling.test(p) && p !== 'package.json');
  check(outside.length === 0, 'completion changes runtime code: ' + outside.join(', '));
  if (changed.includes('package.json')) {
    const { scripts: _before, ...before } = JSON.parse(
      local.fileAt(a.functionsSha, 'package.json')
    );
    const { scripts: _after, ...after } = json('package.json');
    check(equal(before, after), 'completion changes package dependencies');
  }
}

export function validateCheckout(a, scope, env, local = checkout(env)) {
  const { rc, config, gitHead, gitStatus, origin } = local;
  check(
    a.project === project &&
      a.environment === 'production' &&
      a.scope === scope &&
      Object.hasOwn(resources, scope) &&
      (a.mode === 'normal' ||
        (a.mode === 'initial' &&
          scope === 'full' &&
          a.evidence?.initialInfrastructure?.status === 'PASS')),
    'wrong target, scope or blocked initial transition'
  );
  check(
    COMMIT_SHA_PATTERN.test(a.sha) &&
      gitHead === a.sha &&
      gitStatus === '' &&
      /^(https:\/\/github\.com\/|git@github\.com:)Frik580\/SkiAcademy_DB(?:\.git)?$/.test(origin),
    'wrong repository, SHA or dirty checkout'
  );
  if (scope === 'completion') checkCompletionCheckout(a, local);
  check(
    require('firebase-tools/package.json').version === '15.34.1' &&
      rc.projects.prod === project &&
      rc.projects.staging === 'ski-school-staging' &&
      equal(rc.targets[project]?.hosting, { primary: [project] }) &&
      !Array.isArray(config.hosting) &&
      config.hosting.public === 'dist' &&
      !('site' in config.hosting) &&
      !('target' in config.hosting) &&
      config.firestore.rules === 'firestore.rules' &&
      config.storage.rules === 'storage.rules' &&
      config.functions.length === 1 &&
      config.functions[0].source === 'functions' &&
      config.functions[0].codebase === 'default' &&
      equal(config.functions[0].predeploy, [
        'node scripts/stagingFunctionsDeploy.cjs --check-predeploy',
        'npm --prefix "$RESOURCE_DIR" run build',
      ]) &&
      !config.functions[0].postdeploy &&
      [config.hosting, config.firestore, config.storage].every(
        (x) => !x.predeploy && !x.postdeploy
      ) &&
      !config.storage.bucket &&
      !config.storage.target &&
      !config.firestore.database,
    'Firebase alias, targets or configuration'
  );
  // A planned release lists its own phases; without Hosting nothing reads the web config.
  const phases = scope === 'release' && Array.isArray(a.phases) ? a.phases : resources[scope];
  if (phases.includes('hosting')) {
    const problems = hostingEnvironmentProblems(local.vite, env);
    check(!problems.length, 'Hosting environment: ' + problems.join('; '));
  }
  const problems = shellEnvironmentProblems(env);
  check(!problems.length, problems.join('; '));
}

export function validatePlan(a, now = Date.now()) {
  const { phases, baseline, operations, evidence, scope } = a;
  const iam = evidence?.iam;
  const residualIam = iam?.status === residualIamStatus;
  if (residualIam) validateInitialIamApproval(a);
  else
    check(
      iam?.acceptedRisks === undefined && iam?.effective !== residualIamStatus,
      'unapproved residual IAM risk'
    );
  if (a.mode === 'initial') {
    initial.validateInitial(a, check);
    check(
      evidence.initialInfrastructure?.status === 'PASS' &&
        /^[a-f0-9]{64}$/.test(evidence.initialInfrastructure.digest),
      'missing initial infrastructure evidence'
    );
  }
  if (a.transition !== undefined) transitions.validateTransition(a, check);
  const planned = scope === 'release';
  check(
    Array.isArray(phases) &&
      (planned
        ? phases.length > 0 &&
          new Set(phases).size === phases.length &&
          equal(
            phases,
            PHASE_ORDER.filter((p) => phases.includes(p))
          )
        : equal([...phases].sort(), [...resources[scope]].sort())) &&
      (!phases.includes('hosting') || phases.at(-1) === 'hosting') &&
      equal(a.sites, phases.includes('hosting') ? sites : []) &&
      (planned ? validateIndexDelta(a) : equal(a.indexDelta, [])),
    'unapproved phases, Hosting or index delta'
  );
  check(
    planned
      ? ['deploy', 'sync'].includes(a.hostingMode) || !phases.includes('hosting')
      : a.hostingMode === undefined,
    'unapproved Hosting mode'
  );
  // The SDK preview runs inside Functions prepare. No other phase may write before it.
  // Index creation is additive and precedes Functions so that dependent code finds READY indexes.
  check(
    (scope !== 'full' || phases[0] === 'functions') &&
      (!planned ||
        !phases.includes('functions') ||
        phases.filter((p) => p !== 'indexes')[0] === 'functions'),
    'cannot preview the Firebase Functions plan before earlier writes'
  );
  check(
    Date.parse(a.issuedAt) <= now &&
      Date.parse(a.expiresAt) > now &&
      Date.parse(a.expiresAt) - Date.parse(a.issuedAt) <= 3600000,
    'missing or expired approval'
  );
  for (const key of ['compatibility', 'rollback', 'candidateReview', 'transitionOrder']) {
    check(
      evidence?.[key]?.status === 'PASS' && /^[a-f0-9]{64}$/.test(evidence[key].digest),
      'missing evidence ' + key
    );
  }
  if (foreignSkips(a).length)
    check(
      planned &&
        evidence?.isolation?.status === 'PASS' &&
        /^[a-f0-9]{64}$/.test(evidence.isolation.digest) &&
        equal(
          a.functionTargets,
          ids.filter((id) => a.operations[id] !== 'SKIP')
        ),
      'SKIP of a Function at another commit requires isolation evidence'
    );
  check(
    a.deferredFunctions === undefined ||
      (planned &&
        Array.isArray(a.deferredFunctions) &&
        a.deferredFunctions.every((id) => foreignSkips(a).includes(id))),
    'unapproved deferred Functions'
  );
  check(
    baseline &&
      exactKeys(baseline.hosting, sites) &&
      sites.every((site) => /^[0-9a-f]{16}$/.test(baseline.hosting[site])) &&
      exactKeys(baseline.rules, Object.keys(rules)) &&
      Object.values(baseline.rules).every((x) =>
        x?.startsWith('projects/' + project + '/rulesets/')
      ),
    'missing Hosting/Rules rollback versions'
  );
  check(
    exactKeys(
      a.ruleHashes,
      phases.filter((p) => Object.hasOwn(rules, p))
    ) && Object.entries(a.ruleHashes).every(([p, h]) => h === hash(readFileSync(p + '.rules'))),
    'unapproved rules'
  );
  if (scope === 'completion')
    check(
      exactKeys(baseline.functions, ids) &&
        ids.every(
          (id) =>
            revisionLabel.test(baseline.functions[id]?.revision ?? '') &&
            baseline.functions[id].sha === a.functionsSha
        ) &&
        exactKeys(
          baseline.events,
          ids.filter((id) => functions[id].type === 'eventarc')
        ) &&
        Object.values(baseline.events).every((e) => e?.name && e.uid && e.transport?.pubsub) &&
        typeof baseline.projectIamEtag === 'string' &&
        Array.isArray(baseline.indexes),
      'completion requires the accepted post-Functions snapshot'
    );
  if (!phases.includes('functions'))
    return check(
      equal(operations, {}) &&
        (a.functionTargets === undefined || equal(a.functionTargets, [])) &&
        equal(a.managed, {}) &&
        a.serviceIdentityOperations === undefined &&
        a.serviceIdentityWithoutHistoricalUniqueId === undefined,
      'Functions scope expansion'
    );
  require('./productionServiceIdentity.cjs').validateScope(a, check);
  check(
    a.manifestHash === hash(JSON.stringify(manifest)) &&
      iam?.status === (residualIam ? residualIamStatus : 'PASS') &&
      ['troubleshooter', 'owner-approved-alternative', 'automated-iam-check'].includes(
        iam.method
      ) &&
      /^[a-f0-9]{64}$/.test(iam.digest) &&
      typeof iam.principal === 'string' &&
      iam.principal.trim() &&
      iam.bindings === 'PASS' &&
      iam.effective === (residualIam ? residualIamStatus : 'PASS'),
    'IAM UNKNOWN or manifest mismatch'
  );
  check(
    exactKeys(operations, ids) &&
      exactKeys(
        baseline.functions,
        ids.filter((id) => operations[id] !== 'CREATE')
      ) &&
      exactKeys(
        a.managed,
        ids.filter((id) => functions[id].type !== 'http' && operations[id] !== 'SKIP')
      ),
    'unexpected inventory'
  );
  for (const id of ids) {
    const op = operations[id],
      old = baseline.functions[id];
    check(
      ['PATCH', 'CREATE', 'SKIP'].includes(op) &&
        (op === 'CREATE'
          ? evidence.newFunctionsRollback?.status === 'PASS' &&
            /^[a-f0-9]{64}$/.test(evidence.newFunctionsRollback.digest)
          : typeof old?.revision === 'string' &&
            revisionLabel.test(old.revision) &&
            COMMIT_SHA_PATTERN.test(old.sha) &&
            (old.labelSha === undefined ||
              (planned && COMMIT_SHA_PATTERN.test(old.labelSha) && old.labelSha !== old.sha)) &&
            (op !== 'SKIP' || old.sha === a.sha || planned)),
      'operation/rollback ' + id
    );
    if (Object.hasOwn(a.managed, id))
      check(a.managed[id] === functions[id].type + ':' + op, 'unexpected managed change ' + id);
  }
}

// CA-OPS-01: only LIVE indexes from the repository may be created. TEST-only never.
function validateIndexDelta(a) {
  const { live } = desiredIndexes(json('firestore.indexes.json').indexes, testOnlyIndexes.indexes);
  const allowed = new Set(live.map(indexKey));
  const testKeys = new Set(testOnlyIndexes.indexes.map(indexKey));
  const deletes = a.indexDeletes ?? [];
  return (
    Array.isArray(a.indexDelta) &&
    Array.isArray(deletes) &&
    a.indexDelta.every(
      (index) =>
        equal(index, canonicalIndex(index)) &&
        allowed.has(indexKey(index)) &&
        !testKeys.has(indexKey(index))
    ) &&
    new Set(a.indexDelta.map(indexKey)).size === a.indexDelta.length &&
    deletes.every((name) => a.baseline.indexes.includes(name)) &&
    a.phases.includes('indexes') === a.indexDelta.length + deletes.length > 0 &&
    (deletes.length === 0 ||
      a.confirmation?.phrases?.includes('DELETE ' + deletes.length + ' INDEXES'))
  );
}

// The live index set is the baseline, changed only by the approved index phase: every new index
// matches exactly one approved LIVE delta entry and every missing one was confirmed for
// deletion. The parent runner additionally knows the exact created names.
export function approvedIndexSet(a, live, report) {
  const names = live.map((x) => x.name);
  const extra = live.filter((x) => !a.baseline.indexes.includes(x.name));
  const missing = a.baseline.indexes.filter((name) => !names.includes(name));
  const allowed = (a.indexDelta ?? []).map(indexKey);
  const keys = extra.map((x) =>
    indexKey({ ...x, collectionGroup: x.name.match(/\/collectionGroups\/([^/]+)\//)?.[1] })
  );
  return (
    keys.every((key) => allowed.includes(key)) &&
    new Set(keys).size === keys.length &&
    missing.every((name) => (a.indexDeletes ?? []).includes(name)) &&
    (report.createdIndexes === undefined ||
      equal(extra.map((x) => x.name).sort(), [...report.createdIndexes].sort())) &&
    (report.deletedIndexes === undefined ||
      equal(missing.sort(), [...report.deletedIndexes].sort()))
  );
}

// Only read-only GET evidence is retried, and only for explicit transient network failures.
const TRANSIENT_NETWORK_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
]);
const RETRY_DELAYS_MS = [1000, 3000];
const networkCodes = (err) =>
  [err?.original, err?.original?.cause, err?.cause]
    .map((e) => e?.code)
    .filter((code) => typeof code === 'string');

export async function readEvidence(
  read,
  where,
  allowPage = false,
  { isFresh = () => true, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}
) {
  for (let attempt = 1; ; attempt++) {
    let body;
    try {
      ({ body } = await read());
    } catch (err) {
      const codes = networkCodes(err);
      const code = codes.find((c) => TRANSIENT_NETWORK_CODES.has(c)) ?? codes[0];
      if (TRANSIENT_NETWORK_CODES.has(code) && attempt <= RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt - 1]);
        check(isFresh(), 'approval expired during retry ' + where);
        continue;
      }
      const detail = code ?? (err?.status ? 'HTTP ' + err.status : 'UNCLASSIFIED');
      throw new Error(
        'Missing or incomplete evidence ' + where + ' (' + detail + ', attempt ' + attempt + ')'
      );
    }
    if (
      !body ||
      typeof body !== 'object' ||
      !((allowPage || !body.nextPageToken) && !body.unreachable?.length)
    )
      throw new Error('Missing or incomplete evidence ' + where + ' (incomplete response)');
    return body;
  }
}

export async function productionReader({ isFresh = () => true } = {}) {
  const { Client } = require('firebase-tools/lib/apiv2');
  const account = require('firebase-tools/lib/auth').selectAccount(undefined, process.cwd());
  check(account?.user?.email && !process.env.FIREBASE_TOKEN, 'explicit Firebase user required');
  const authenticated = await require('firebase-tools/lib/requireAuth').requireAuth(
    { ...account, project },
    true
  );
  check(authenticated === account.user.email, 'explicit Firebase user required');
  const get = (service, path, allowPage = false) => {
    const client = new Client({
      urlPrefix: 'https://' + service + '.googleapis.com',
      auth: true,
    });
    return readEvidence(
      () => client.get('/' + path),
      service + ' ' + path.split('?')[0],
      allowPage,
      { isFresh }
    );
  };
  const projectPolicy = async () => {
    const client = new Client({
      urlPrefix: 'https://cloudresourcemanager.googleapis.com',
      auth: true,
    });
    const { body } = await client.post('/v1/projects/' + project + ':getIamPolicy', {
      options: { requestedPolicyVersion: 3 },
    });
    return body;
  };
  const testActAs = async (resource) => {
    // The CLI informational IAM helper can be disabled by environment.
    const client = new Client({ urlPrefix: 'https://iam.googleapis.com', auth: true });
    const permission = 'iam.serviceAccounts.actAs';
    const { body } = await client.post('/v1/' + resource + ':testIamPermissions', {
      permissions: [permission],
    });
    return body.permissions?.includes(permission) === true;
  };
  return { get, projectPolicy, testActAs, principal: account.user.email };
}

export async function hostingVersions(get) {
  const versions = {};
  for (const site of sites) {
    const path = 'sites/' + site;
    const result = await get('firebasehosting', 'v1beta1/' + path + '/releases?pageSize=1', true);
    const version = result.releases?.[0]?.version;
    check(
      version?.name?.startsWith(path + '/versions/') && version.status === 'FINALIZED',
      'missing live version ' + site
    );
    versions[site] = version.name.split('/').at(-1);
  }
  return versions;
}

export async function ruleVersions(get) {
  const versions = {};
  for (const [key, id] of Object.entries(rules)) {
    const release = await get('firebaserules', 'v1/projects/' + project + '/releases/' + id);
    check(
      release.rulesetName?.startsWith('projects/' + project + '/rulesets/'),
      'missing ruleset ' + key
    );
    versions[key] = release.rulesetName;
  }
  return versions;
}

async function infrastructure(get, a, after, current, report = {}) {
  const prefix = 'projects/' + project;
  if (a.mode === 'initial' && !after) {
    const database = prefix + '/databases/(default)';
    const db = await get('firestore', 'v1/' + database);
    check(
      db.name === database &&
        db.locationId === manifest.eventRegion &&
        db.pointInTimeRecoveryEnablement === 'POINT_IN_TIME_RECOVERY_ENABLED' &&
        db.deleteProtectionState === 'DELETE_PROTECTION_ENABLED' &&
        Date.parse(db.earliestVersionTime) < Date.now(),
      'Production PITR or delete protection unavailable'
    );
    const { backups } = await get(
      'firestore',
      'v1/' + prefix + '/locations/' + manifest.eventRegion + '/backups?pageSize=50'
    );
    check(
      backups?.some(
        (b) =>
          b.database === database &&
          b.state === 'READY' &&
          Date.parse(b.snapshotTime) >= Date.now() - 48 * 3600000 &&
          Date.parse(b.expireTime) > Date.parse(a.expiresAt)
      ),
      'missing recent READY backup'
    );
  }
  const accounts = [runtime, builder.split('/').at(-1)];
  for (const email of accounts) {
    const sa = await get('iam', 'v1/' + prefix + '/serviceAccounts/' + email);
    check(sa.email === email && !sa.disabled, 'missing identity ' + email);
  }
  const role = await get('iam', 'v1/' + manifest.role.name);
  check(
    !role.deleted &&
      role.stage !== 'DISABLED' &&
      equal(role.includedPermissions?.sort(), [...manifest.role.permissions].sort()),
    'CarveRuntimeAuth'
  );
  const version = await get(
    'secretmanager',
    'v1/' + prefix + '/secrets/' + manifest.secret.secret + '/versions/' + manifest.secret.version
  );
  check(version.state === 'ENABLED', 'missing secret version');
  // This Firestore endpoint accepts only the default page size.
  const indexes = await get(
    'firestore',
    'v1/' + prefix + '/databases/(default)/collectionGroups/-/indexes'
  );
  check(
    approvedIndexSet(a, indexes.indexes, report) &&
      indexes.indexes.every((x) => x.state === 'READY') &&
      indexes.indexes.some(
        (x) =>
          x.name.includes('/verified_chat_messages/') &&
          x.queryScope === 'COLLECTION' &&
          equal(
            x.fields.map((f) => [f.fieldPath, f.order]),
            [
              ['isHomework', 'ASCENDING'],
              ['timestamp', 'DESCENDING'],
              ['__name__', 'DESCENDING'],
            ]
          )
      ),
    'LIVE index not READY or unexpected index delta'
  );
  await managedInfrastructure(get, a, after, current);
}

async function managedInfrastructure(get, a, after, current, absent = []) {
  const prefix = 'projects/' + project;
  const transitioning = a.mode === 'initial';
  const active = ids.filter(
    (id) => (after || a.operations[id] !== 'CREATE') && !absent.includes(id)
  );
  const invokers = transitioning ? a.invokers : initial.invokerPlan();
  const jobs =
    (await get('cloudscheduler', 'v1/' + prefix + '/locations/' + region + '/jobs?pageSize=100'))
      .jobs ?? [];
  const events =
    (await get('eventarc', 'v1/' + prefix + '/locations/-/triggers?pageSize=100')).triggers ?? [];
  check(
    jobs.length === active.filter((id) => functions[id].type === 'scheduler').length &&
      events.length === active.filter((id) => functions[id].type === 'eventarc').length,
    'managed inventory drift'
  );
  for (const id of active) {
    const spec = functions[id];
    const identity = transitioning && !after ? initial.oldRuntime : runtime;
    if (spec.type === 'scheduler') {
      const job = jobs.find((j) => j.name.endsWith('/firebase-schedule-' + id + '-' + region));
      check(job?.state === 'ENABLED', 'inactive Scheduler ' + id);
      checkJob(
        job,
        id,
        identity,
        transitioning ? (a.baseline.jobs[id].audience ?? null) : undefined
      );
      if (transitioning && !after)
        check(
          job.userUpdateTime === a.baseline.jobs[id].userUpdateTime,
          'Scheduler baseline drift ' + id
        );
    }
    if (spec.type === 'eventarc') {
      const event = events.find((x) => x.destination?.cloudFunction === nameOf(id));
      check(
        event?.name?.startsWith(prefix + '/locations/' + manifest.eventRegion + '/triggers/') &&
          event.serviceAccount === identity &&
          event.transport?.pubsub?.topic?.startsWith(prefix + '/topics/') &&
          event.eventFilters.length === 4 &&
          event.eventFilters.every(
            (f) => f.attribute !== 'document' || f.operator === 'match-path-pattern'
          ) &&
          equal(Object.fromEntries(event.eventFilters.map((f) => [f.attribute, f.value])), {
            database: '(default)',
            namespace: '(default)',
            document: spec.document,
            type: spec.eventType,
          }),
        'Eventarc drift ' + id
      );
      if (transitioning && a.operations[id] !== 'CREATE') {
        const old = a.baseline.events[id];
        check(
          event.name === old.name && event.uid === old.uid && equal(event.transport, old.transport),
          'Eventarc replacement ' + id
        );
      }
      if (transitioning || invokers[id]) {
        const fnEvent = current.get(nameOf(id))?.eventTrigger;
        check(
          fnEvent?.trigger === event.name &&
            fnEvent.pubsubTopic === event.transport.pubsub.topic &&
            fnEvent.serviceAccountEmail === identity,
          'Function and Eventarc route mismatch ' + id
        );
      }
    }
    if (spec.type !== 'http' || invokers[id]) {
      const service = initial.serviceOf(id);
      const run = await get('run', 'v2/' + service);
      const policy = await get(
        'run',
        'v2/' + service + ':getIamPolicy?options.requestedPolicyVersion=3'
      );
      check(run.name === service, 'unexpected Cloud Run service ' + id);
      guard.checkServedMemory(id, run.template?.containers, {
        unwritten: !after || a.operations[id] === 'SKIP',
      });
      if (transitioning && !after && a.evidence.iam.status === residualIamStatus)
        check(
          policy.etag === a.baseline.iamPolicyEtags.existingInvokers[id],
          'existing invoker IAM baseline changed ' + id
        );
      initial.verifyInvoker(
        run,
        policy,
        invokers[id]?.member ?? initial.runtimeMember,
        true,
        check
      );
    }
  }
}

// The live fleet must still be exactly the accepted post-Functions state.
async function completionSnapshot(a, reader, current) {
  const { get } = reader;
  for (const id of ids) {
    const fn = current.get(nameOf(id));
    check(
      fn?.serviceConfig?.revision === a.baseline.functions[id].revision &&
        fn.labels?.commit_sha === a.functionsSha,
      'completion Functions drift ' + id
    );
  }
  const events =
    (await get('eventarc', 'v1/projects/' + project + '/locations/-/triggers?pageSize=100'))
      .triggers ?? [];
  check(events.length === Object.keys(a.baseline.events).length, 'completion Eventarc drift');
  for (const [id, old] of Object.entries(a.baseline.events)) {
    const event = events.find((x) => x.destination?.cloudFunction === nameOf(id));
    check(
      event?.name === old.name && event.uid === old.uid && equal(event.transport, old.transport),
      'completion Eventarc drift ' + id
    );
  }
  const iam = await reader.projectPolicy();
  check(iam.etag === a.baseline.projectIamEtag, 'project IAM baseline changed');
  const indexes = await get(
    'firestore',
    'v1/projects/' + project + '/databases/(default)/collectionGroups/-/indexes'
  );
  check(
    equal(indexes.indexes.map((x) => x.name).sort(), a.baseline.indexes) &&
      indexes.indexes.every((x) => x.state === 'READY'),
    'LIVE index not READY or unexpected index delta'
  );
}

export async function liveGate(a, reader, phase, report) {
  const { get, principal } = reader;
  if (!phase || phase === 'child') {
    const target = await get('cloudresourcemanager', 'v1/projects/' + project);
    check(target.projectId === project && target.projectNumber === number, 'wrong live project');
    if (a.evidence.iam?.status === residualIamStatus)
      check(!target.parent, 'Production IAM ancestry changed');
  }
  const hosting = await hostingVersions(get);
  const versions = await ruleVersions(get);
  const expected = report.hosting ?? a.baseline.hosting;
  const expectedRules = report.rules ?? a.baseline.rules;
  report.hosting = hosting;
  report.rules = versions;
  for (const site of sites) {
    const changed = phase === (site === project ? 'hosting' : 'clone');
    check((hosting[site] !== expected[site]) === changed, 'Hosting version drift ' + site);
  }
  for (const key of Object.keys(rules)) {
    if (
      phase !== key &&
      !(
        phase === 'child' &&
        a.phases.indexOf(key) >= 0 &&
        a.phases.indexOf(key) < a.phases.indexOf('functions')
      )
    )
      check(versions[key] === expectedRules[key], 'Rules drift ' + key);
    else {
      const set = await get('firebaserules', 'v1/' + versions[key]);
      check(
        set.source?.files?.length === 1 && hash(set.source.files[0].content) === a.ruleHashes[key],
        'Rules mismatch ' + key
      );
    }
  }
  if (phase === 'child') phase = null;
  if (phase && phase !== 'functions' && phase !== 'clone') return;
  const includesFunctions = a.phases.includes('functions');
  if (!includesFunctions && phase) return;
  if (includesFunctions) check(principal === a.evidence.iam.principal, 'wrong IAM principal');
  if (a.mode === 'initial') {
    const iam = await reader.projectPolicy();
    check(iam.etag === a.baseline.projectIamEtag, 'project IAM baseline changed');
    if (!phase && a.evidence.iam.status === residualIamStatus)
      await verifyInitialIamBaseline(a, iam, reader);
  }

  const inventory = await get(
    'cloudfunctions',
    'v2/projects/' + project + '/locations/-/functions?pageSize=100'
  );
  const current = new Map(inventory.functions.map((fn) => [fn.name, fn]));
  check(current.size === inventory.functions.length, 'duplicate Function');
  if (!phase && a.mode !== 'initial') {
    // No normal release can substitute for the initial change of identities.
    check(
      current.size > 0 &&
        inventory.functions.every(
          (fn) =>
            fn.buildConfig?.serviceAccount === builder &&
            fn.serviceConfig?.serviceAccountEmail === runtime
        ),
      'initial identity transition required'
    );
    if (!includesFunctions) {
      // Hosting, Rules and indexes stay releasable while the pinned addition is not created yet.
      const absent =
        a.scope === 'release'
          ? transitions.missingCreates(
              ids.filter((id) => current.has(nameOf(id))),
              check
            )
          : [];
      // The same holds until the pinned Functions, already out of the manifest, are deleted.
      const retired =
        a.scope === 'release'
          ? transitions.remainingDeletes(
              [...current.keys()].map((name) => name.split('/').at(-1)),
              check
            )
          : [];
      check(
        current.size === ids.length - absent.length + retired.length &&
          ids.every((id) => absent.includes(id) || current.has(nameOf(id))),
        'initial fleet transition required'
      );
      await managedInfrastructure(get, a, false, current, absent);
      if (a.scope === 'completion') await completionSnapshot(a, reader, current);
      return;
    }
    // The pinned CLI attempts an IAM write *after* creating HTTP/callable or scheduled services.
    check(
      a.transition ||
        !ids.some((id) => a.operations[id] === 'CREATE' && functions[id].type !== 'eventarc'),
      'CREATE requires a separately approved post-create invoker transition'
    );
    // A new signal needs its invoker granted too, which only a transition may do.
    check(
      a.transition || !ids.some((id) => a.operations[id] === 'CREATE'),
      'initial managed service transition required'
    );
  }
  if (phase)
    report.changed = ids.filter(
      (id) =>
        current.has(nameOf(id)) &&
        current.get(nameOf(id)).serviceConfig.revision !== a.baseline.functions[id]?.revision
    );
  await infrastructure(get, a, !!phase, current, report);
  const policy = guard.makePolicy(a, (name) => get('run', 'v2/' + name));
  if (!phase) {
    policy.baseline(current);
    for (const fn of current.values()) {
      const id = fn.name.split('/').at(-1);
      guard.checkConfig(fn, id, a.baseline.functions[id].labelSha ?? a.baseline.functions[id].sha, {
        identity: a.mode === 'initial' ? initial.oldRuntime : runtime,
        live: true,
        unwritten: true,
      });
    }
  } else {
    const { createGuard } = require('./stagingFunctionsDeploy.cjs');
    await createGuard(policy).verifyDeployment(
      new Map(ids.map((id) => [nameOf(id), a.operations[id] === 'SKIP' ? 'skip' : 'update'])),
      { ...inventory, unreachable: [] },
      {
        readBuild: (name) => get('cloudbuild', 'v1/' + name),
        readRun: (name) => get('run', 'v2/' + name),
      }
    );
  }
}

export function verifyCompiledProvenance(source, compiled, sha) {
  const buildTimestamp = source.match(/buildTimestamp: '([^']+)'/)?.[1];
  const expected = renderFunctionsProvenanceModule({
    commitSha: sha,
    buildTimestamp,
    dirty: false,
  });
  check(source.replaceAll('\r\n', '\n') === expected, 'Functions source provenance');
  const ts = require('typescript');
  const result = ts.transpileModule(expected, {
    fileName: 'deploymentProvenance.ts',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      sourceMap: true,
    },
  });
  check(
    compiled.replaceAll('\r\n', '\n') === result.outputText.replaceAll('\r\n', '\n'),
    'Functions artifact'
  );
}

// Firebase deploys the bundle, so the bundle itself must carry the approved commit.
export function verifyBundledProvenance(source, bundle, sha) {
  const buildTimestamp = source.match(/buildTimestamp: '([^']+)'/)?.[1];
  const baked = [
    ...bundle.matchAll(/commitSha:"([0-9a-f]{40})",buildTimestamp:"([^"]+)",dirty:(true|false)/g),
  ];
  check(
    baked.length === 1 &&
      baked[0][1] === sha &&
      baked[0][2] === buildTimestamp &&
      baked[0][3] === 'false',
    'Functions bundle'
  );
}

export function checkArtifact(phase, sha) {
  if (phase === 'hosting') {
    const info = parseHostingBuildInfo(json('dist/build-info.json'));
    check(
      info.environment === 'production' &&
        info.commitSha === sha &&
        !info.dirty &&
        info.firebaseProjectId === project,
      'Hosting artifact'
    );
  } else {
    const source = readFileSync('functions/src/generated/deploymentProvenance.ts', 'utf8');
    const compiled = readFileSync('functions/lib/generated/deploymentProvenance.js', 'utf8');
    verifyCompiledProvenance(source, compiled, sha);
    verifyBundledProvenance(source, readFileSync('functions/lib/bundle/functions.js', 'utf8'), sha);
  }
}
