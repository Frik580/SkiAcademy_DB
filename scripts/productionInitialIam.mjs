import { isDeepStrictEqual as equal } from 'node:util';
import { COMMIT_SHA_PATTERN } from './deploymentProvenance.mjs';
import guard from './productionFunctions.cjs';
import initial from './productionInitial.cjs';
import manifest from './productionIdentity.json' with { type: 'json' };

const { check, nameOf } = guard;
const { project, number, region, runtime, builder, bindings } = manifest;
const parent = 'projects/' + project;
const projectResource = '//cloudresourcemanager.googleapis.com/' + parent;
const serviceAccount = (email) => parent + '/serviceAccounts/' + email;
const runtimeResource = '//iam.googleapis.com/' + serviceAccount(runtime);
const builderResource = '//iam.googleapis.com/' + builder;
const actAs = 'iam.serviceAccounts.actAs';
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const existingInvokerIds = Object.entries(manifest.functions)
  .filter(([id, fn]) => fn.type !== 'http' && !manifest.initialCreates.includes(id))
  .map(([id]) => id)
  .sort();
const agents = {
  functions: ['cloudfunctions', 'gcf-admin-robot'],
  build: ['cloudbuild', 'gcp-sa-cloudbuild'],
  eventarc: ['eventarc', 'gcp-sa-eventarc'],
  pubsub: ['pubsub', 'gcp-sa-pubsub'],
  scheduler: ['cloudscheduler', 'gcp-sa-cloudscheduler'],
  run: ['run', 'serverless-robot-prod'],
};
const agentEmail = ([, host]) => 'service-' + number + '@' + host + '.iam.gserviceaccount.com';
const repository = parent + '/locations/' + region + '/repositories/gcf-artifacts';
const secret = 'projects/' + number + '/secrets/' + manifest.secret.secret;
const mediaBucket = project + '.firebasestorage.app';
const sourceBucket = 'gcf-v2-sources-' + number + '-' + region;
const scopedPolicies = {
  media: [
    'storage',
    'storage/v1/b/' + mediaBucket + '/iam?optionsRequestedPolicyVersion=3',
    runtime,
    bindings.runtime[mediaBucket],
  ],
  source: [
    'storage',
    'storage/v1/b/' + sourceBucket + '/iam?optionsRequestedPolicyVersion=3',
    builder.split('/').at(-1),
    bindings.builder[sourceBucket],
  ],
  repository: [
    'artifactregistry',
    'v1/' + repository + ':getIamPolicy?options.requestedPolicyVersion=3',
    builder.split('/').at(-1),
    bindings.builder[region + '/gcf-artifacts'],
  ],
  secret: [
    'secretmanager',
    'v1/' + secret + ':getIamPolicy?options.requestedPolicyVersion=3',
    runtime,
    bindings.runtime[manifest.secret.secret],
  ],
};

export const residualIamStatus = 'RESIDUAL_RISK_ACCEPTED';
const tuple = ({ principal, resource, permission }) => ({ principal, resource, permission });
const tupleKey = (value) => JSON.stringify(tuple(value));

// Only deployment operations whose failure stops the runner can use UNKNOWN.
// Firestore data access and actual OIDC delivery are not covered by those stop gates.
export function initialIamChecks(a) {
  const rows = [];
  const add = (principal, resource, permissions, deferrable = false) => {
    for (const permission of permissions)
      rows.push({ principal, resource, permission, deferrable });
  };
  const caller = a.evidence.iam.principal;
  const agent = (kind) => agentEmail(agents[kind]);
  const addDeployment = (principal, resource, permissions) =>
    add(principal, resource, permissions, true);
  addDeployment(caller, projectResource, [
    'cloudfunctions.functions.list',
    'cloudfunctions.functions.create',
    'cloudfunctions.functions.sourceCodeSet',
    'cloudfunctions.functions.setIamPolicy',
    'run.services.create',
    'firebaserules.rulesets.get',
    'firebaserules.rulesets.create',
  ]);
  for (const id of Object.keys(a.baseline.functions))
    addDeployment(caller, '//cloudfunctions.googleapis.com/' + nameOf(id), [
      'cloudfunctions.functions.get',
      'cloudfunctions.functions.update',
    ]);
  for (const id of manifest.initialCreates)
    addDeployment(caller, '//run.googleapis.com/' + initial.serviceOf(id), [
      'run.services.get',
      'run.services.getIamPolicy',
      'run.services.setIamPolicy',
    ]);
  for (const id of Object.keys(a.baseline.jobs))
    addDeployment(
      caller,
      '//cloudscheduler.googleapis.com/' + initial.jobOf(id).replace(parent, 'projects/' + number),
      ['cloudscheduler.jobs.get', 'cloudscheduler.jobs.update']
    );
  for (const id of ['cloud.firestore', 'firebase.storage%2F' + mediaBucket])
    addDeployment(caller, '//firebaserules.googleapis.com/' + parent + '/releases/' + id, [
      'firebaserules.releases.get',
      'firebaserules.releases.create',
      'firebaserules.releases.update',
    ]);
  for (const site of [project, 'carveacademy'])
    addDeployment(caller, '//firebasehosting.googleapis.com/sites/' + site, [
      'firebasehosting.sites.get',
      'firebasehosting.sites.update',
    ]);
  addDeployment(agent('functions'), projectResource, ['cloudbuild.builds.create']);
  addDeployment(agent('functions'), builderResource, [actAs]);
  addDeployment(agent('build'), builderResource, ['iam.serviceAccounts.getAccessToken']);
  addDeployment(agent('eventarc'), projectResource, [
    'pubsub.topics.create',
    'pubsub.subscriptions.create',
  ]);
  for (const {
    transport: { pubsub },
  } of Object.values(a.baseline.events)) {
    addDeployment(agent('eventarc'), '//pubsub.googleapis.com/' + pubsub.topic, [
      'pubsub.topics.get',
    ]);
    addDeployment(agent('eventarc'), '//pubsub.googleapis.com/' + pubsub.subscription, [
      'pubsub.subscriptions.get',
    ]);
  }
  for (const kind of ['pubsub', 'scheduler'])
    add(agent(kind), runtimeResource, ['iam.serviceAccounts.getOpenIdToken'], false);
  addDeployment(agent('run'), '//artifactregistry.googleapis.com/' + repository, [
    'artifactregistry.repositories.downloadArtifacts',
  ]);
  add(
    runtime,
    '//firestore.googleapis.com/' + parent + '/databases/(default)',
    [
      'datastore.entities.get',
      'datastore.entities.list',
      'datastore.entities.create',
      'datastore.entities.update',
      'datastore.entities.delete',
    ],
    false
  );
  return rows;
}

export function validateInitialIamApproval(a) {
  const iam = a.evidence.iam;
  const { existingInvokers, ...etags } = a.baseline?.iamPolicyEtags ?? {};
  check(
    a.project === project &&
      a.environment === 'production' &&
      a.mode === 'initial' &&
      a.scope === 'full' &&
      COMMIT_SHA_PATTERN.test(a.sha) &&
      iam.status === residualIamStatus &&
      iam.effective === residualIamStatus &&
      iam.method === 'owner-approved-alternative' &&
      Array.isArray(iam.acceptedRisks) &&
      iam.acceptedRisks.length > 0 &&
      equal(Object.keys(etags).sort(), Object.keys(scopedPolicies).sort()) &&
      Object.values(etags).every(nonempty) &&
      equal(Object.keys(existingInvokers ?? {}).sort(), existingInvokerIds) &&
      Object.values(existingInvokers ?? {}).every(nonempty),
    'missing exact initial IAM risk approval or IAM baseline'
  );
}

export function validateInitialIamEvidence(a, record) {
  validateInitialIamApproval(a);
  check(
    equal(record.directActAs, {
      [runtimeResource]: 'DIRECT_PERMISSION_CHECK_PASS',
      [builderResource]: 'DIRECT_PERMISSION_CHECK_PASS',
    }),
    'missing direct actAs evidence for both dedicated identities'
  );
  const required = new Map(initialIamChecks(a).map((row) => [tupleKey(row), row]));
  const accepted = [];
  check(Array.isArray(record.checks), 'missing exact IAM checks');
  for (const row of record.checks) {
    const key = tupleKey(row);
    const expected = required.get(key);
    check(expected, 'unexpected or duplicate IAM check ' + key);
    required.delete(key);
    check(nonempty(row.evidence), 'missing IAM check evidence ' + key);
    if (row.result === 'VERIFIED') continue;
    check(row.result === 'UNKNOWN', 'mandatory IAM check failed ' + key + ': ' + row.result);
    check(
      expected.deferrable &&
        row.impact === 'AVAILABILITY_ONLY' &&
        [row.limitation, row.consequence, row.detection, row.recovery].every(nonempty),
      'IAM risk cannot be deferred ' + key
    );
    accepted.push(tuple(row));
  }
  check(required.size === 0, 'missing mandatory IAM checks');
  check(
    equal(a.evidence.iam.acceptedRisks, accepted),
    'owner IAM risk approval does not match the exact UNKNOWN checks'
  );
}

function requireGrant(policy, email, role) {
  check(
    policy.bindings?.some(
      (binding) =>
        binding.role === role &&
        !binding.condition &&
        binding.members?.includes('serviceAccount:' + email)
    ),
    'missing mandatory IAM binding ' + email + ' / ' + role
  );
}

export async function verifyInitialIamBaseline(a, iam, { get, testActAs }) {
  for (const role of bindings.runtime.project) requireGrant(iam, runtime, role);
  for (const role of bindings.builder.project) requireGrant(iam, builder.split('/').at(-1), role);
  for (const agent of Object.values(agents))
    requireGrant(iam, agentEmail(agent), 'roles/' + agent[0] + '.serviceAgent');
  for (const [key, [service, path, email, role]] of Object.entries(scopedPolicies)) {
    const policy = await get(service, path);
    check(policy.etag === a.baseline.iamPolicyEtags[key], 'scoped IAM baseline changed: ' + key);
    requireGrant(policy, email, role);
  }
  const attachment = encodeURIComponent('cloudresourcemanager.googleapis.com/projects/' + number);
  const deny = await get('iam', 'v2/policies/' + attachment + '/denypolicies?pageSize=10');
  check((deny.policies ?? []).length === 0, 'unexpected Production IAM deny policy');
  for (const account of [serviceAccount(runtime), builder])
    check(await testActAs(account), 'direct actAs denied or unverified on ' + account);
}

// CA-OPS-01: automated read-only IAM evidence for a normal release. The same mandatory grants,
// scoped grants, deny policies and direct actAs checks as the initial baseline, but without the
// historical etag pins of the initial transition. The deploy principal's actAs is tested by IAM
// itself (testIamPermissions evaluates inherited allow and deny for the caller).
export async function automatedIamEvidence({ get, projectPolicy, testActAs, principal }) {
  const checks = [];
  const iam = await projectPolicy();
  check(typeof iam?.etag === 'string' && iam.etag.length > 0, 'project IAM policy unreadable');
  for (const role of bindings.runtime.project) {
    requireGrant(iam, runtime, role);
    checks.push('project ' + role + ' -> runtime');
  }
  for (const role of bindings.builder.project) {
    requireGrant(iam, builder.split('/').at(-1), role);
    checks.push('project ' + role + ' -> builder');
  }
  for (const agent of Object.values(agents)) {
    requireGrant(iam, agentEmail(agent), 'roles/' + agent[0] + '.serviceAgent');
    checks.push('service agent ' + agent[0]);
  }
  for (const [key, [service, path, email, role]] of Object.entries(scopedPolicies)) {
    requireGrant(await get(service, path), email, role);
    checks.push('scoped ' + key + ' ' + role);
  }
  const attachment = encodeURIComponent('cloudresourcemanager.googleapis.com/projects/' + number);
  const deny = await get('iam', 'v2/policies/' + attachment + '/denypolicies?pageSize=10');
  check((deny.policies ?? []).length === 0, 'unexpected Production IAM deny policy');
  checks.push('no project deny policy');
  for (const account of [serviceAccount(runtime), builder]) {
    check(await testActAs(account), 'direct actAs denied or unverified on ' + account);
    checks.push('actAs ' + account.split('/').at(-1));
  }
  check(nonempty(principal), 'unknown deploy principal');
  return { projectIamEtag: iam.etag, principal, checks, bindings: 'PASS', effective: 'PASS' };
}
