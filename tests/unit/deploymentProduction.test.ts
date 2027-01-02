// @vitest-environment node
import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReleaseCommand } from '../../scripts/runReleaseCommand.mjs';
import { renderFunctionsProvenanceModule } from '../../scripts/deploymentProvenance.mjs';
import {
  liveGate,
  productionReader,
  readEvidence,
  validatePlan,
  readApproval,
  verifyBundledProvenance,
  verifyCompiledProvenance,
} from '../../scripts/productionRelease.mjs';
import {
  initialIamChecks,
  residualIamStatus,
  verifyInitialIamBaseline,
} from '../../scripts/productionInitialIam.mjs';
import manifest from '../../scripts/productionIdentity.json';
import pkg from '../../package.json';
import config from '../../firebase.json';
import graph from '../../docs/operations/ca-sec-07h-graph.json';
import stage from '../../docs/operations/ca-sec-07h-stage.json';
import prod from '../../docs/operations/ca-sec-07h-prod.json';
import infra from '../../docs/operations/ca-sec-07h-infra.json';
import {
  CA_ARCH_01,
  CA_PERF_02,
  CHAT_STREAM_MEMORY,
  REPOSITORY_RESIZE,
  REPOSITORY_RETIREMENT,
  REPOSITORY_TRANSITION,
  pinResize,
  pinRetirement,
  pinTransition,
  webEnvironment,
} from './productionDeployFixtures';

const require = createRequire(import.meta.url);
const {
  makePolicy,
  checkConfig,
  checkJob,
  nameOf,
} = require('../../scripts/productionFunctions.cjs');
const { createGuard, checkPredeploy } = require('../../scripts/stagingFunctionsDeploy.cjs');
const {
  addInvoker,
  invokerPlan,
  oldRuntime,
  oldBuilder,
  serviceOf,
  verifyInvoker,
} = require('../../scripts/productionInitial.cjs');
// Keep cold SDK loading out of individual test deadlines, regardless of test order.
const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
const { Fabricator } = require('firebase-tools/lib/deploy/functions/release/fabricator');
const { project, number, functions, region, runtime, builder } = manifest;
const ids = Object.keys(functions) as (keyof typeof functions)[];
// CA-PERF-02 added these after the audited 67-Function inventory was recorded.
const addedAfterAudit = ['scheduledReconcilePublicHome', 'syncPublicHomeInstructorRating'];
// CA-ARCH-01 removed these after it. The recorded inventory itself stays as it was.
const retiredAfterAudit = ['executeTestSessionLifecycle', 'queryTestSessionReadModels'];
const notRetired = (id: string) => !retiredAfterAudit.includes(id);
const auditedIds = ids.filter((id) => !addedAfterAudit.includes(id)) as (keyof typeof stage)[];
const sha = 'b'.repeat(40);
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const proof = { status: 'PASS', digest: 'c'.repeat(64) };
const phasesByScope = {
  full: ['functions', 'firestore', 'storage', 'hosting'],
  functions: ['functions'],
  hosting: ['hosting'],
  rules: ['firestore'],
  completion: ['firestore', 'storage', 'hosting'],
};
type Scope = keyof typeof phasesByScope;
const completionEvent = (id: string) => ({
  name: 'projects/' + project + '/locations/eur3/triggers/' + id,
  uid: 'uid-' + id,
  transport: { pubsub: { topic: 'projects/' + project + '/topics/t' } },
});
function fixture(scope: Scope = 'full') {
  const phases = [...phasesByScope[scope]];
  const has = phases.includes('functions');
  const operations = Object.fromEntries(has ? ids.map((id) => [id, 'PATCH']) : []);
  const baseline = {
    serviceAgentUniqueIds: {} as Record<string, string>,
    projectIamEtag: 'approved-etag',
    functions: Object.fromEntries(
      has || scope === 'completion'
        ? ids.map((id) => [id, { revision: id.toLowerCase().slice(0, 53) + '-00001-abc', sha }])
        : []
    ),
    rules: {
      firestore: 'projects/' + project + '/rulesets/old',
      storage: 'projects/' + project + '/rulesets/storage',
    },
    hosting: { [project]: 'a'.repeat(16), carveacademy: 'b'.repeat(16) },
    indexes: [
      'projects/' +
        project +
        '/databases/(default)/collectionGroups/verified_chat_messages/indexes/foo',
    ],
  };
  const approval = {
    environment: 'production',
    project,
    sha,
    mode: 'normal',
    projectNumber: number,
    serviceIdentityWithoutHistoricalUniqueId: phases.includes('functions')
      ? ['pubsub', 'eventarc'].map((s) => `service-${number}@gcp-sa-${s}.iam.gserviceaccount.com`)
      : undefined,
    serviceIdentityOperations: phases.includes('functions')
      ? [...require('../../scripts/productionServiceIdentity.cjs').operations]
      : undefined,
    scope,
    phases,
    operations,
    baseline,
    issuedAt: new Date(Date.now() - 5000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    evidence: {
      candidateReview: proof,
      compatibility: proof,
      rollback: proof,
      transitionOrder: proof,
      newFunctionsRollback: proof,
      iam: {
        ...proof,
        method: 'troubleshooter',
        principal: 'test',
        bindings: 'PASS',
        effective: 'PASS',
      },
    },
    manifestHash: digest(JSON.stringify(manifest)),
    sites: phases.includes('hosting') ? [project, 'carveacademy'] : [],
    ruleHashes: Object.fromEntries(
      phases
        .filter((p) => ['firestore', 'storage'].includes(p))
        .map((p) => [p, digest(readFileSync(p + '.rules'))])
    ),
    indexDelta: [] as string[],
    functionsSha: scope === 'completion' ? sha : undefined,
    managed: Object.fromEntries(
      has
        ? ids
            .filter((id) => functions[id].type !== 'http')
            .map((id) => [id, functions[id].type + ':PATCH'])
        : []
    ),
  };
  if (scope === 'completion')
    Object.assign(baseline, {
      events: Object.fromEntries(
        ids.filter((id) => functions[id].type === 'eventarc').map((id) => [id, completionEvent(id)])
      ),
    });
  const local = {
    changedSince: vi.fn((_from: string): string[] => []),
    fileAt: vi.fn((_rev: string, path: string) => readFileSync(path, 'utf8')),
    rc: JSON.parse(readFileSync('.firebaserc', 'utf8')),
    config: structuredClone(config),
    gitHead: sha,
    gitStatus: '',
    origin: 'https://github.com/Frik580/SkiAcademy_DB.git',
    vite: webEnvironment(),
  };
  const calls: string[] = [];
  const spawnDeploy = vi.fn((cmd: string) => {
    calls.push(cmd);
    return { status: 0 };
  });
  const verify = vi.fn(({ verifyArgv }: { verifyArgv: string[] }) => {
    calls.push(verifyArgv.join(' '));
    return { exitCode: 0 };
  });
  const liveGate = vi.fn((_a: unknown, _r: unknown, p: string | null) => {
    calls.push('check:' + p);
  });
  const options = {
    env: {},
    spawnDeploy,
    runPostVerify: verify,
    production: {
      local,
      readApproval: () => approval,
      reader: () => ({}),
      checkArtifact: vi.fn(),
      liveGate,
    },
  };
  // CA-OPS-01: npm commands now plan first; the external-approval release keys are unchanged.
  const releaseKey = {
    full: 'full:prod',
    functions: 'functions:prod',
    hosting: 'hosting:prod',
    rules: 'rules:prod',
    completion: 'completion:prod',
  } as const;
  const script = 'node scripts/runReleaseCommand.mjs ' + releaseKey[scope];
  const run = () => runReleaseCommand(script.split(' '), options);
  return { approval, local, calls, options, run, script, spawnDeploy, verify, liveGate };
}

describe('production release entrypoints', () => {
  it('routes the npm full release through preflight, builds, checked phases and dual Hosting', async () => {
    const { run, calls, script } = fixture();
    expect(script).toBe('node scripts/runReleaseCommand.mjs full:prod');
    expect((await runReleaseCommand([...script.split(' '), '--project', 'staging'])).exitCode).toBe(
      2
    );
    expect((await run()).report.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(calls).toEqual([
      'check:null',
      'npm run build:functions',
      'npm run build:prod',
      'check:null',
      'node --use-system-ca scripts/productionFunctions.cjs',
      'check:functions',
      '--environment production --functions-only',
      'firebase deploy --project prod --only firestore:rules',
      'check:firestore',
      'firebase deploy --project prod --only storage',
      'check:storage',
      'firebase deploy --project prod --only hosting',
      'check:hosting',
      '--environment production --functions --primary-only',
      'check:beforeClone',
      'firebase hosting:clone ski-school-8f3ca:live carveacademy:live --project ski-school-8f3ca',
      'check:clone',
      '--environment production --functions',
    ]);
  });
  it('routes completion through Rules and dual Hosting without Functions writes', async () => {
    const { run, calls, script } = fixture('completion');
    expect(script).toBe('node scripts/runReleaseCommand.mjs completion:prod');
    expect((await run()).report.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(calls).toEqual([
      'check:null',
      'npm run build:prod',
      'check:null',
      'firebase deploy --project prod --only firestore:rules',
      'check:firestore',
      'firebase deploy --project prod --only storage',
      'check:storage',
      'firebase deploy --project prod --only hosting',
      'check:hosting',
      '--environment production --primary-only',
      'check:beforeClone',
      'firebase hosting:clone ski-school-8f3ca:live carveacademy:live --project ski-school-8f3ca',
      'check:clone',
      '--environment production',
    ]);
  });
  const completionRejects: [string, (f: Fixture) => void][] = [
    ['initial mode', (f) => (f.approval.mode = 'initial')],
    ['Functions phase', (f) => f.approval.phases.unshift('functions')],
    ['Functions operation', (f) => (f.approval.operations = { [ids[0]]: 'PATCH' })],
    ['managed change', (f) => (f.approval.managed = { [ids[0]]: 'eventarc:PATCH' })],
    [
      'Service Usage POST',
      (f) => (f.approval.serviceIdentityOperations = ['POST generateServiceIdentity']),
    ],
    ['index delta', (f) => f.approval.indexDelta.push('create LIVE')],
    ['missing Functions SHA', (f) => delete f.approval.functionsSha],
    [
      'foreign Functions revision',
      (f) => (f.approval.baseline.functions[ids[0]].sha = 'c'.repeat(40)),
    ],
    [
      'missing Eventarc snapshot',
      (f) => delete f.approval.baseline.events.deliverDomainOutboxOnCreate,
    ],
    [
      'runtime code change',
      (f) => {
        f.approval.functionsSha = 'c'.repeat(40);
        f.local.changedSince.mockReturnValue(['scripts/x.mjs', 'functions/src/index.ts']);
      },
    ],
    [
      'Hosting code change',
      (f) => {
        f.approval.functionsSha = 'c'.repeat(40);
        f.local.changedSince.mockReturnValue(['src/App.tsx']);
      },
    ],
    [
      'dependency change',
      (f) => {
        f.approval.functionsSha = 'c'.repeat(40);
        f.local.changedSince.mockReturnValue(['package.json']);
        f.local.fileAt.mockReturnValue(JSON.stringify({ ...pkg, dependencies: {} }));
      },
    ],
  ];
  it.each(completionRejects)('rejects completion with %s before any write', async (_, change) => {
    const f = fixture('completion');
    change(f);
    expect((await f.run()).exitCode).not.toBe(0);
    expect(f.spawnDeploy).not.toHaveBeenCalled();
    expect(f.liveGate).not.toHaveBeenCalled();
  });
  it('accepts completion on a tooling-only SHA after the deployed Functions SHA', async () => {
    const f = fixture('completion');
    f.approval.functionsSha = 'c'.repeat(40);
    for (const id of ids) f.approval.baseline.functions[id].sha = 'c'.repeat(40);
    f.local.changedSince.mockReturnValue([
      'scripts/productionRelease.mjs',
      'tests/unit/x.ts',
      'package.json',
    ]);
    expect((await f.run()).report.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(f.local.changedSince).toHaveBeenCalledWith('c'.repeat(40));
  });
  it.each(['rules', 'hosting', 'functions'] as const)(
    'limits %s to its requested scope',
    async (scope) => {
      const { run, spawnDeploy } = fixture(scope);
      expect((await run()).verified).toBe(true);
      expect(spawnDeploy).toHaveBeenCalledTimes({ rules: 1, hosting: 3, functions: 2 }[scope]);
    }
  );
  it('blocks Rules before Functions preview without issuing a write', async () => {
    const f = fixture();
    f.approval.phases = ['firestore', 'functions', 'storage', 'hosting'];
    expect((await f.run()).report.status).toBe('PLAN_REJECTED');
    expect(f.spawnDeploy).not.toHaveBeenCalled();
  });
  it('blocks missing or mismatched external approval', async () => {
    expect(() => readApproval({})).toThrow('missing');
    expect(() =>
      readApproval({ CARVE_PRODUCTION_APPROVAL: 'package.json', CARVE_APPROVAL_SHA256: 'x' })
    ).toThrow('digest');
    expect(() => checkPredeploy({ GCLOUD_PROJECT: project })).toThrow('production');
  });
  type Fixture = ReturnType<typeof fixture>;
  const rejects: [string, (f: Fixture) => void][] = [
    ['project', (f) => (f.approval.project = 'ski-school-staging')],
    ['alias', (f) => (f.local.rc.projects.prod = 'other')],
    ['ambiguous', (f) => Object.assign(f.options.env, { GCLOUD_PROJECT: 'other' })],
    ['Hosting target', (f) => (f.local.rc.targets[project].hosting.primary = ['other'])],
    ['SHA', (f) => (f.local.gitHead = 'a'.repeat(40))],
    ['dirty', (f) => (f.local.gitStatus = ' M file')],
    ['origin', (f) => (f.local.origin = 'other')],
    ['candidate', (f) => (f.approval.evidence.candidateReview = { ...proof, status: 'UNKNOWN' })],
    ['IAM', (f) => (f.approval.evidence.iam.effective = 'UNKNOWN')],
    ['mode', (f) => (f.approval.mode = 'initial')],
    ['expired', (f) => (f.approval.expiresAt = '2020-01-01')],
    ['manifest', (f) => (f.approval.manifestHash = '')],
    ['scope', (f) => f.approval.phases.push('storage')],
    ['unexpected function', (f) => (f.approval.operations.extra = 'PATCH')],
    ['missing function', (f) => delete f.approval.operations[ids[0]]],
    ['event', (f) => delete f.approval.managed.syncClientUserSignal],
    ['schedule', (f) => (f.approval.managed.scheduledDeliverDomainOutbox = 'DELETE')],
    ...['DELETE', 'RECREATE', 'DELETE_AND_RECREATE', 'CREATE'].map(
      (op) =>
        [op, (f: Fixture) => (f.approval.operations[ids[0]] = op)] as [string, (f: Fixture) => void]
    ),
    ...['create LIVE', 'delete', 'create TEST'].map(
      (op) => [op, (f: Fixture) => f.approval.indexDelta.push(op)] as [string, (f: Fixture) => void]
    ),
  ];
  it.each(rejects)('rejects %s before any external write', async (_, change) => {
    const f = fixture();
    change(f);
    expect((await f.run()).exitCode).not.toBe(0);
    expect(f.spawnDeploy).not.toHaveBeenCalled();
  });
  it.each(['functions', 'firestore', 'storage', 'hosting', 'clone'])(
    'stops on %s verification failure',
    async (phase) => {
      const f = fixture();
      f.liveGate.mockImplementation((_a, _r, p) => {
        if (p === phase) throw new Error('drift');
      });
      const result = await f.run();
      expect(result.report.status).toBe('VERIFICATION_FAILED');
      expect(result.report.failedPhase).toBe('verify:' + phase);
      expect(f.spawnDeploy).toHaveBeenCalledTimes(
        3 + ['functions', 'firestore', 'storage', 'hosting', 'clone'].indexOf(phase)
      );
    }
  );
  it.each([
    'build:functions',
    'productionFunctions',
    'firestore:rules',
    'only storage',
    'only hosting',
    'hosting:clone',
  ])('never retries after %s failure', async (step) => {
    const f = fixture();
    f.spawnDeploy.mockImplementation((cmd) => ({ status: cmd.includes(step) ? 1 : 0 }));
    const outcome = await f.run();
    expect(outcome.exitCode).toBe(1);
    expect(f.spawnDeploy.mock.calls.at(-1)?.[0]).toContain(step);
    if (step === 'hosting:clone') expect(outcome.report.status).toBe('HOSTING_SYNC_FAILED');
  });
  it('does not reuse approval after a partial release', async () => {
    const f = fixture();
    f.liveGate
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('baseline changed');
      });
    expect((await f.run()).report.status).toBe('PRECONDITION_FAILED');
    expect(f.spawnDeploy).toHaveBeenCalledTimes(2);
  });
});

function initialFixture() {
  const f = fixture();
  const a = Object.assign(f.approval, {
    mode: 'initial',
    identityMigration: { oldRuntime, oldBuilder, runtime, builder },
    invokers: invokerPlan(),
    evidence: { ...f.approval.evidence, initialInfrastructure: { ...proof } },
    baseline: {
      ...f.approval.baseline,
      projectIamEtag: 'approved-etag',
      events: Object.fromEntries(
        infra.event.triggers.map((event) => [
          event.destination.cloudFunction.split('/').at(-1),
          { name: event.name, uid: event.uid, transport: event.transport },
        ])
      ),
      jobs: Object.fromEntries(
        infra.jobs.jobs.map((job) => [
          job.name.split('/firebase-schedule-')[1].replace('-' + region, ''),
          { userUpdateTime: '2026-11-17T21:22:45Z', audience: job.httpTarget.uri },
        ])
      ),
    },
  });
  // The recorded infrastructure predates these two, their baseline is synthetic.
  const { functions: added } = manifest;
  a.baseline.jobs.scheduledReconcilePublicHome = {
    userUpdateTime: '2026-11-17T21:22:45Z',
    audience: added.scheduledReconcilePublicHome.uri,
  };
  a.baseline.events.syncPublicHomeInstructorRating = {
    name: `projects/${project}/locations/${manifest.eventRegion}/triggers/syncpublichomeinstructorrating-000001`,
    uid: 'synthetic',
    transport: {
      pubsub: {
        topic: `projects/${project}/topics/synthetic-topic`,
        subscription: `projects/${project}/subscriptions/synthetic-subscription`,
      },
    },
  };
  for (const id of manifest.initialCreates) {
    a.operations[id] = 'CREATE';
    delete a.baseline.functions[id];
    if (functions[id as keyof typeof functions].type === 'eventarc')
      a.managed[id] = 'eventarc:CREATE';
  }
  for (const old of Object.values(a.baseline.functions))
    Object.assign(old, { updateTime: '2026-11-17T21:22:45Z' });
  return { ...f, approval: a };
}

function residualIamFixture() {
  const f = initialFixture();
  const a = f.approval;
  const iam = Object.assign(a.evidence.iam, {
    status: residualIamStatus,
    effective: residualIamStatus,
    method: 'owner-approved-alternative',
    principal: 'owner@example.test',
    acceptedRisks: [
      {
        principal: 'owner@example.test',
        resource: '//firebasehosting.googleapis.com/sites/carveacademy',
        permission: 'firebasehosting.sites.update',
      },
    ],
  });
  const iamPolicyEtags = {
    media: 'media',
    source: 'source',
    repository: 'repository',
    secret: 'secret',
    existingInvokers: Object.fromEntries(
      [...Object.keys(a.baseline.events), ...Object.keys(a.baseline.jobs)].map((id) => [id, 'etag'])
    ),
  };
  Object.assign(a.baseline, { iamPolicyEtags });
  const checks = initialIamChecks(a).map(({ principal, resource, permission }) => ({
    principal,
    resource,
    permission,
    result: 'VERIFIED',
    evidence: 'Synthetic receipt for this tuple',
  }));
  const risk = checks.find(
    ({ resource, permission }) =>
      resource.endsWith('/carveacademy') && permission === 'firebasehosting.sites.update'
  )!;
  Object.assign(risk, {
    result: 'UNKNOWN',
    limitation: 'Unsupported exact resource in diagnostic API',
    impact: 'AVAILABILITY_ONLY',
    consequence: 'Secondary clone cannot complete',
    detection: 'Clone operation fails',
    recovery: 'Stop and reconcile both Hosting versions',
  });
  const directActAs = {
    ['//iam.googleapis.com/projects/' + project + '/serviceAccounts/' + runtime]:
      'DIRECT_PERMISSION_CHECK_PASS',
    ['//iam.googleapis.com/' + builder]: 'DIRECT_PERMISSION_CHECK_PASS',
  };
  return { ...f, checks, directActAs, risk, iam, iamPolicyEtags };
}

function writeResidualApproval(f: ReturnType<typeof residualIamFixture>, dir: string) {
  const a = f.approval;
  const evidence = Object.fromEntries(
    Object.entries(a.evidence).map(([kind, proofEntry]) => {
      const record = JSON.stringify({
        ...proofEntry,
        kind,
        project: a.project,
        scope: a.scope,
        sha: a.sha,
        phases: a.phases,
        baselineHash: digest(JSON.stringify(a.baseline)),
        manifestHash: a.manifestHash,
        ...(kind === 'iam' ? { checks: f.checks, directActAs: f.directActAs } : {}),
        ...(kind === 'initialInfrastructure'
          ? {
              identityMigration: a.identityMigration,
              managed: a.managed,
              invokers: a.invokers,
            }
          : {}),
      });
      writeFileSync(join(dir, kind + '.json'), record);
      return [kind, { ...proofEntry, digest: digest(record) }];
    })
  );
  const body = JSON.stringify({ ...a, evidence });
  const path = join(dir, 'approval.json');
  writeFileSync(path, body);
  return { CARVE_PRODUCTION_APPROVAL: path, CARVE_APPROVAL_SHA256: digest(body) };
}

describe('initial residual IAM acceptance', () => {
  async function withEvidence(
    run: (f: ReturnType<typeof residualIamFixture>, dir: string) => void | Promise<void>
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'initial-residual-iam-'));
    try {
      await run(residualIamFixture(), dir);
    } finally {
      for (const file of readdirSync(dir)) unlinkSync(join(dir, file));
      rmdirSync(dir);
    }
  }

  it('accepts a signed exact diagnostic risk and stops after a partial Function failure', async () => {
    await withEvidence(async (f, dir) => {
      const env = writeResidualApproval(f, dir);
      expect(() => validatePlan(readApproval(env))).not.toThrow();
      f.spawnDeploy.mockImplementation((cmd) => ({
        status: Number(cmd.includes('productionFunctions')),
      }));
      f.liveGate.mockImplementation((_a, _r, phase, ...rest: unknown[]) => {
        if (phase === 'functions')
          Object.assign(rest[0] as object, { changed: ['bookingChatMedia'] });
      });
      const result = await runReleaseCommand(f.script.split(' '), {
        ...f.options,
        env,
        production: { ...f.options.production, readApproval },
      });
      expect(result.report.status).toBe('PARTIAL_DEPLOYMENT');
      expect(result.report.next).toContain('fresh approval');
      expect(f.spawnDeploy.mock.calls.map(([cmd]) => cmd)).toEqual([
        'npm run build:functions',
        'npm run build:prod',
        'node --use-system-ca scripts/productionFunctions.cjs',
      ]);
    });
  });

  it.each([
    ['unknown without owner approval', 'does not match'],
    ['blanket waiver', 'does not match'],
    ['confirmed ACCESS_DENIED', 'mandatory IAM check failed'],
    ['missing tuple', 'missing mandatory IAM checks'],
    ['duplicate tuple', 'unexpected or duplicate IAM check'],
    ['missing invoker etag', 'missing exact initial IAM risk approval or IAM baseline'],
    ['absent actAs', 'missing direct actAs evidence'],
    ['mandatory Firestore evidence', 'IAM risk cannot be deferred'],
    ['uncontrolled impact', 'IAM risk cannot be deferred'],
    ['normal mode', 'missing exact initial IAM risk approval'],
    ['wrong project', 'unbound evidence'],
    ['changed digest', 'wrong evidence digest iam'],
  ])('rejects %s even with a signed approval file', async (fault, error) => {
    await withEvidence((f, dir) => {
      if (fault === 'unknown without owner approval')
        f.iam.acceptedRisks[0].resource = '//firebasehosting.googleapis.com/sites/' + project;
      if (fault === 'blanket waiver')
        f.iam.acceptedRisks = [{ principal: '*', resource: '*', permission: '*' }];
      if (fault === 'confirmed ACCESS_DENIED') f.risk.result = 'ACCESS_DENIED';
      if (fault === 'missing tuple') f.checks.shift();
      if (fault === 'duplicate tuple') f.checks.push(f.checks[0]);
      if (fault === 'missing invoker etag')
        delete f.iamPolicyEtags.existingInvokers.scheduledDeliverDomainOutbox;
      if (fault === 'absent actAs') delete f.directActAs['//iam.googleapis.com/' + builder];
      if (fault === 'mandatory Firestore evidence')
        f.checks.find(({ permission }) => permission === 'datastore.entities.get')!.result =
          'UNKNOWN';
      if (fault === 'uncontrolled impact') Object.assign(f.risk, { impact: 'DATA_INTEGRITY' });
      if (fault === 'normal mode') f.approval.mode = 'normal';
      if (fault === 'wrong project') f.approval.project = 'ski-school-staging';
      const env = writeResidualApproval(f, dir);
      if (fault === 'changed digest') writeFileSync(join(dir, 'iam.json'), '{}');
      expect(() => validatePlan(readApproval(env))).toThrow(error);
    });
  });

  describe('read-only evidence retries', () => {
    const network = (code: string) =>
      Object.assign(new Error('fetch failed'), { original: { code } });
    const run = (read: () => Promise<unknown>, isFresh = () => true) => {
      const sleep = vi.fn(async () => undefined);
      return { sleep, result: readEvidence(read, 'svc path', true, { isFresh, sleep }) };
    };

    it('retries an explicit transient network error with 1s and 3s delays', async () => {
      const read = vi
        .fn()
        .mockRejectedValueOnce(network('UND_ERR_CONNECT_TIMEOUT'))
        .mockRejectedValueOnce(network('ECONNRESET'))
        .mockResolvedValue({ body: { releases: [] } });
      const { sleep, result } = run(read);
      await expect(result).resolves.toEqual({ releases: [] });
      expect(read).toHaveBeenCalledTimes(3);
      expect(sleep.mock.calls).toEqual([[1000], [3000]]);
    });

    it('fails closed after three attempts and keeps the original code', async () => {
      const read = vi.fn().mockRejectedValue(network('UND_ERR_CONNECT_TIMEOUT'));
      const { result } = run(read);
      await expect(result).rejects.toThrow(
        'Missing or incomplete evidence svc path (UND_ERR_CONNECT_TIMEOUT, attempt 3)'
      );
      expect(read).toHaveBeenCalledTimes(3);
    });

    it.each([
      [Object.assign(new Error('denied'), { status: 403 }), 'HTTP 403'],
      [network('ECONNREFUSED'), 'ECONNREFUSED'],
      [new Error('unknown'), 'UNCLASSIFIED'],
    ])('does not retry non-transient errors (%#)', async (error, detail) => {
      const read = vi.fn().mockRejectedValue(error);
      const { sleep, result } = run(read);
      await expect(result).rejects.toThrow('(' + detail + ', attempt 1)');
      expect(read).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('stops retrying when the approval has expired', async () => {
      const read = vi.fn().mockRejectedValue(network('ETIMEDOUT'));
      const { result } = run(read, () => false);
      await expect(result).rejects.toThrow('approval expired during retry svc path');
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('does not retry an incomplete response', async () => {
      const read = vi.fn().mockResolvedValue({ body: { unreachable: ['x'] } });
      await expect(run(read).result).rejects.toThrow('(incomplete response)');
      expect(read).toHaveBeenCalledTimes(1);
    });
  });

  it.each([null, 'other@example.test'])(
    'rejects a Firebase identity mismatch (%s)',
    async (identity) => {
      const auth = require('firebase-tools/lib/auth');
      const requireAuth = require('firebase-tools/lib/requireAuth');
      const selected = vi
        .spyOn(auth, 'selectAccount')
        .mockReturnValue({ user: { email: 'owner@example.test' } });
      const authenticate = vi.spyOn(requireAuth, 'requireAuth').mockResolvedValue(identity);
      try {
        await expect(productionReader()).rejects.toThrow('explicit Firebase user required');
        expect(authenticate).toHaveBeenCalledWith(expect.any(Object), true);
      } finally {
        authenticate.mockRestore();
        selected.mockRestore();
      }
    }
  );

  it.each([null, 'child'])('rejects changed Production IAM ancestry at %s', async (phase) => {
    const { approval } = residualIamFixture();
    const reader = {
      get: vi.fn(async () => ({
        projectId: project,
        projectNumber: number,
        parent: { type: 'folder', id: '1' },
      })),
      principal: approval.evidence.iam.principal,
    };
    await expect(liveGate(approval, reader, phase, {})).rejects.toThrow('IAM ancestry changed');
    expect(reader.get).toHaveBeenCalledTimes(1);
  });

  it.each(['none', 'missing binding', 'conditional binding', 'scoped IAM drift', 'deny', 'actAs'])(
    'uses live IAM baseline checks for %s',
    async (fault) => {
      const { approval } = residualIamFixture();
      const binding = (role: string, email: string) => ({
        role,
        members: ['serviceAccount:' + email],
      });
      const build = builder.split('/').at(-1)!;
      const agentBindings = [
        ['cloudfunctions', 'gcf-admin-robot'],
        ['cloudbuild', 'gcp-sa-cloudbuild'],
        ['eventarc', 'gcp-sa-eventarc'],
        ['pubsub', 'gcp-sa-pubsub'],
        ['cloudscheduler', 'gcp-sa-cloudscheduler'],
        ['run', 'serverless-robot-prod'],
      ].map(([role, host]) =>
        binding(
          'roles/' + role + '.serviceAgent',
          'service-' + number + '@' + host + '.iam.gserviceaccount.com'
        )
      );
      const projectPolicy = {
        bindings: [
          ...manifest.bindings.runtime.project.map((role) => binding(role, runtime)),
          ...manifest.bindings.builder.project.map((role) => binding(role, build)),
          ...agentBindings,
        ],
      };
      const mediaBinding = binding('roles/storage.objectUser', runtime);
      if (fault === 'conditional binding')
        Object.assign(mediaBinding, { condition: { expression: 'true' } });
      const replies = [
        {
          etag: fault === 'scoped IAM drift' ? 'unexpected' : 'media',
          bindings: fault === 'missing binding' ? [] : [mediaBinding],
        },
        { etag: 'source', bindings: [binding('roles/storage.objectViewer', build)] },
        { etag: 'repository', bindings: [binding('roles/artifactregistry.writer', build)] },
        { etag: 'secret', bindings: [binding('roles/secretmanager.secretAccessor', runtime)] },
        { policies: fault === 'deny' ? [{}] : [] },
      ];
      const reader = {
        get: vi.fn(async () => replies.shift()),
        testActAs: vi.fn(async (account: string) => fault !== 'actAs' || account !== builder),
      };
      const result = verifyInitialIamBaseline(approval, projectPolicy, reader);
      if (fault === 'none') {
        await expect(result).resolves.toBeUndefined();
        expect(reader.testActAs.mock.calls.flat()).toEqual([
          'projects/' + project + '/serviceAccounts/' + runtime,
          builder,
        ]);
        expect(reader.get).toHaveBeenCalledTimes(5);
      } else {
        await expect(result).rejects.toThrow(
          /missing mandatory IAM binding|scoped IAM baseline changed|deny policy|actAs denied/
        );
      }
    }
  );
});

describe('initial production transition', () => {
  it('accepts only the approved 55 PATCH and 12 CREATE through the full entrypoint', async () => {
    const f = initialFixture();
    expect(Object.values(f.approval.operations).filter((op) => op === 'PATCH')).toHaveLength(55);
    expect(Object.values(f.approval.operations).filter((op) => op === 'CREATE')).toHaveLength(12);
    expect((await f.run()).verified).toBe(true);
    expect(f.calls.filter((call) => call.includes('scripts/productionFunctions.cjs'))).toHaveLength(
      1
    );
    expect(f.calls.indexOf('check:functions')).toBeLessThan(
      f.calls.indexOf('firebase deploy --project prod --only firestore:rules')
    );
  });

  it.each(['missing', 'wrong scope', 'DELETE', 'RECREATE', 'public signal', 'identity', 'expired'])(
    'rejects %s before build or deployment',
    async (fault) => {
      const f = initialFixture();
      const a = f.approval;
      if (fault === 'missing') a.evidence.initialInfrastructure.status = 'UNKNOWN';
      if (fault === 'wrong scope') a.scope = 'functions';
      if (['DELETE', 'RECREATE'].includes(fault)) a.operations.bookingChatMedia = fault;
      if (fault === 'public signal') a.invokers.syncClientUserSignal.member = 'allUsers';
      if (fault === 'identity') a.identityMigration.oldRuntime = runtime;
      if (fault === 'expired') a.expiresAt = '2020-01-01';
      expect((await f.run()).exitCode).toBe(1);
      expect(f.spawnDeploy).not.toHaveBeenCalled();
    }
  );

  it.each([
    'partial PATCH',
    'partial CREATE',
    'invoker',
    'IAM delta',
    'Eventarc',
    'Scheduler',
    'builder',
    'runtime',
  ])('stops before Rules on %s and requires a fresh baseline', async (fault) => {
    const f = initialFixture();
    const failuresInChild = ['partial PATCH', 'partial CREATE', 'invoker', 'IAM delta'].includes(
      fault
    );
    if (failuresInChild) {
      f.spawnDeploy.mockImplementation((cmd) => ({
        status: Number(cmd.includes('productionFunctions')),
      }));
    }
    f.liveGate.mockImplementation((_a, _r, phase, ...rest: unknown[]) => {
      if (phase !== 'functions') return;
      Object.assign(rest[0] as object, {
        changed: [fault === 'partial CREATE' ? 'chatMessagesStream' : 'bookingChatMedia'],
      });
      throw new Error(fault);
    });
    const result = await f.run();
    expect(result.report.status).toBe(
      failuresInChild ? 'PARTIAL_DEPLOYMENT' : 'VERIFICATION_FAILED'
    );
    expect(result.report.next).toContain('fresh approval');
    expect(f.spawnDeploy.mock.calls.at(-1)?.[0]).toContain('productionFunctions');
  });

  it('checks the legacy identities in initial mode and rejects a partially converted baseline', () => {
    const { approval } = initialFixture();
    const id = 'bookingChatMedia';
    const name = nameOf(id);
    const existing = {
      name,
      environment: 'GEN_2',
      state: 'ACTIVE',
      updateTime: '2026-11-17T21:22:45Z',
      serviceConfig: {
        service: serviceOf(id),
        revision: approval.baseline.functions[id].revision,
        serviceAccountEmail: oldRuntime,
      },
      buildConfig: { serviceAccount: oldBuilder },
    };
    const policy = makePolicy(approval);
    expect(() => policy.existing(existing, name)).not.toThrow();
    expect(() =>
      policy.existing({ ...existing, buildConfig: { serviceAccount: builder } }, name)
    ).toThrow('baseline drift');
    expect(() => makePolicy({ ...approval, mode: 'normal' }).existing(existing, name)).toThrow(
      'baseline drift'
    );
  });

  it('validates the initial scope with the recorded Production revisions', () => {
    const { approval } = initialFixture();
    const current = new Map(
      Object.entries(prod)
        .filter(([id]) => notRetired(id))
        .map(([id, recorded]) => {
          const name = nameOf(id);
          const revision = recorded.options.revision;
          const service = recorded.run.latestReadyRevision.split('/revisions/')[0];
          expect(recorded.run.latestReadyRevision).toBe(`${serviceOf(id)}/revisions/${revision}`);
          Object.assign(approval.baseline.functions[id], {
            revision,
            sha: recorded.sha,
            updateTime: recorded.updated,
          });
          return [
            name,
            {
              name,
              environment: recorded.generation,
              state: recorded.state,
              updateTime: recorded.updated,
              serviceConfig: { service, revision, serviceAccountEmail: recorded.revisionSA },
              buildConfig: { serviceAccount: recorded.serviceAccount },
            },
          ];
        })
    );
    expect(current.size).toBe(53);
    expect(
      approval.baseline.functions.queryInstructorParticipantRecommendationHistoryReadModels.revision
    ).toBe('queryinstructorparticipantrecommendationhistoryreadmo-00003-hab');
    expect(Object.values(approval.operations).sort()).toEqual([
      ...Array(12).fill('CREATE'),
      ...Array(55).fill('PATCH'),
    ]);
    expect(() => validatePlan(approval)).not.toThrow();
    // Not part of the recorded fleet.
    for (const id of addedAfterAudit) delete approval.baseline.functions[id];
    expect(() => makePolicy(approval).baseline(current)).not.toThrow();
  });

  it.each([
    ['bookingChatMedia', 'bookingchatmedia-00001-abc'],
    [
      'queryInstructorParticipantRecommendationHistoryReadModels',
      'queryinstructorparticipantrecommendationhistoryreadmo-00003-hab',
    ],
  ])('accepts the exact baseline label for %s from the expected service', (id, revision) => {
    const { approval } = initialFixture();
    const name = nameOf(id);
    const old = approval.baseline.functions[id];
    old.revision = revision;
    const existing = {
      name,
      environment: 'GEN_2',
      state: 'ACTIVE',
      updateTime: '2026-11-17T21:22:45Z',
      serviceConfig: { revision, service: serviceOf(id), serviceAccountEmail: oldRuntime },
      buildConfig: { serviceAccount: oldBuilder },
    };
    const policy = makePolicy(approval);
    expect(() => validatePlan(approval)).not.toThrow();
    expect(() => policy.existing(existing, name)).not.toThrow();
    const { serviceConfig } = existing;
    for (const service of [
      serviceOf('optimizeImage'),
      serviceOf(id).replace(project, 'other-project'),
      serviceOf(id).replace(region, 'europe-west1'),
    ]) {
      expect(() =>
        policy.existing({ ...existing, serviceConfig: { ...serviceConfig, service } }, name)
      ).toThrow('baseline drift');
    }
    expect(() =>
      policy.existing(
        { ...existing, serviceConfig: { ...serviceConfig, revision: 'different-00001-abc' } },
        name
      )
    ).toThrow('baseline drift');
  });

  it.each(['', 'Bad-Revision', 'revision-', 'revision/name', 'revision\n', 'a'.repeat(64)])(
    'rejects malformed baseline revision %j',
    (revision) => {
      const { approval } = initialFixture();
      approval.baseline.functions.bookingChatMedia.revision = revision;
      expect(() => validatePlan(approval)).toThrow('operation/rollback bookingChatMedia');
    }
  );
});

describe('initial invoker policy', () => {
  const check = (valid: boolean, message: string) => {
    if (!valid) throw new Error(message);
  };
  it.each(manifest.initialCreates)(
    'adds exactly the approved binding for %s and preserves conditions',
    async (id) => {
      const delta = invokerPlan()[id];
      const run = { name: delta.service };
      const existing = {
        etag: 'before',
        version: 3,
        bindings: [
          {
            role: 'roles/run.viewer',
            members: ['user:viewer@example.test'],
            condition: { expression: 'true', title: 'existing' },
          },
        ],
      };
      const inspect = vi.fn().mockResolvedValueOnce({ run, policy: existing });
      const send = vi.fn(async (_service, policy) => {
        inspect.mockResolvedValueOnce({
          run,
          policy: { ...policy, etag: 'after', bindings: [...policy.bindings].reverse() },
        });
      });
      await addInvoker(delta, inspect, send, check, () => {});
      expect(send).toHaveBeenCalledExactlyOnceWith(delta.service, {
        ...existing,
        bindings: [...existing.bindings, { role: 'roles/run.invoker', members: [delta.member] }],
      });
    }
  );

  it('refuses a public Eventarc grant, a missing etag and disabled IAM', () => {
    const delta = invokerPlan().syncClientUserSignal;
    const run = { name: delta.service };
    expect(() =>
      verifyInvoker(
        run,
        {
          etag: '123',
          bindings: [{ role: 'roles/run.invoker', members: ['allUsers', delta.member] }],
        },
        delta.member,
        true,
        check
      )
    ).toThrow('public');
    expect(() => verifyInvoker(run, {}, delta.member, false, check)).toThrow('etag');
    expect(() =>
      verifyInvoker(
        { ...run, invokerIamDisabled: true },
        { etag: '123' },
        delta.member,
        false,
        check
      )
    ).toThrow('enforcement');
  });

  it('stops on a concurrent modification or unexpected policy delta', async () => {
    const delta = invokerPlan().protectedImages;
    const run = { name: delta.service };
    const inspect = vi
      .fn()
      .mockResolvedValueOnce({ run, policy: { etag: 'before' } })
      .mockResolvedValueOnce({
        run,
        policy: {
          etag: 'after',
          bindings: [
            { role: delta.role, members: [delta.member] },
            { role: 'roles/run.viewer', members: ['user:unexpected@example.test'] },
          ],
        },
      });
    const send = vi.fn();
    await expect(addInvoker(delta, inspect, send, check, () => {})).rejects.toThrow(
      'unexpected IAM delta'
    );
    expect(send).toHaveBeenCalledTimes(1);
    const conflict = vi.fn().mockRejectedValue(new Error('etag conflict'));
    await expect(
      addInvoker(
        delta,
        vi.fn().mockResolvedValue({ run, policy: { etag: 'before' } }),
        conflict,
        check,
        () => {}
      )
    ).rejects.toThrow('etag conflict');
    expect(conflict).toHaveBeenCalledTimes(1);
  });
});

it('keeps Firebase CLI IAM writes blocked while applying the approved scheduler and invoker deltas', async () => {
  const { approval } = initialFixture();
  const { Client } = require('firebase-tools/lib/apiv2');
  const scheduler = require('firebase-tools/lib/gcp/cloudscheduler');
  const run = require('firebase-tools/lib/gcp/run');
  const originals = {
    request: Client.prototype.request,
    cleanup: require('firebase-tools/lib/functions/artifacts').checkCleanupPolicy,
    retry: require('firebase-tools/lib/deploy/functions/prompts').promptForFailurePolicies,
    upload: gcf.generateUploadUrl,
    resolve: require('firebase-tools/lib/deploy/functions/build').resolveBackend,
    createJob: scheduler.createOrReplaceJob,
    deleteJob: scheduler.deleteJob,
    createInvoker: run.setInvokerCreate,
    updateInvoker: run.setInvokerUpdate,
  };
  const source = { object: 'release.zip', bucket: 'gcf-v2-sources-' + number + '-' + region };
  const jobs = new Map();
  const policies = new Map();
  type Wire = {
    method: string;
    path: string;
    body?: Record<string, unknown>;
    queryParams?: Record<string, string>;
  };
  const sent = vi.fn(async ({ path, method, body }: Wire) => {
    const name = path.slice(1).split(':')[0];
    if (jobs.has(name)) {
      if (method === 'PATCH') jobs.set(name, { ...jobs.get(name), ...body });
      return { body: jobs.get(name) };
    }
    if (path.endsWith(':getIamPolicy')) return { body: policies.get(name) ?? { etag: 'read' } };
    if (path.endsWith(':setIamPolicy')) {
      policies.set(name, { ...(body?.policy as object), etag: 'written' });
      return { body: policies.get(name) };
    }
    return { body: { name } };
  });
  const policy = makePolicy(approval);
  try {
    Client.prototype.request = sent;
    gcf.generateUploadUrl = async () => ({
      storageSource: source,
      uploadUrl: 'https://storage.googleapis.com/upload',
    });
    policy.install();
    const prompts = require('firebase-tools/lib/deploy/functions/prompts');
    expect(() =>
      prompts.promptForFailurePolicies({}, { endpoints: {} }, { endpoints: {} })
    ).toThrow('unexpected retry policy');
    await gcf.generateUploadUrl(project, region);
    for (const id of [
      ...Object.keys(approval.baseline.jobs),
      ...manifest.initialCreates,
    ] as (keyof typeof functions)[]) {
      const spec = functions[id];
      const eventTrigger =
        'document' in spec
          ? {
              eventType: spec.eventType,
              triggerRegion: 'eur3',
              serviceAccountEmail: runtime,
              retryPolicy: 'RETRY_POLICY_RETRY',
              eventFilters: [
                { attribute: 'namespace', value: '(default)' },
                { attribute: 'database', value: '(default)' },
                { attribute: 'document', operator: 'match-path-pattern', value: spec.document },
              ],
            }
          : undefined;
      policy.payload(
        {
          name: nameOf(id),
          eventTrigger,
          labels: {
            commit_sha: sha,
            commit_dirty: 'false',
            'deployment-scheduled': String(spec.type === 'scheduler'),
          },
          serviceConfig: {
            ...manifest.profiles[spec.profile],
            serviceAccountEmail: runtime,
            secretEnvironmentVariables: spec.secret ? [manifest.secret] : [],
          },
          buildConfig: {
            entryPoint: id,
            runtime: manifest.node,
            source: { storageSource: source },
          },
        },
        approval.operations[id] === 'CREATE' ? 'create' : 'update'
      );
      const service =
        'projects/' + project + '/locations/' + region + '/services/' + id.toLowerCase();
      if ('schedule' in spec) {
        const job = {
          name:
            'projects/' +
            project +
            '/locations/' +
            region +
            '/jobs/firebase-schedule-' +
            id +
            '-' +
            region,
          schedule: spec.schedule,
          timeZone: spec.timeZone,
          attemptDeadline: '180s',
          httpTarget: {
            uri: spec.uri,
            httpMethod: 'POST',
            oidcToken: { serviceAccountEmail: oldRuntime, audience: spec.uri },
          },
        };
        jobs.set(job.name, {
          ...job,
          state: 'ENABLED',
          userUpdateTime: approval.baseline.jobs[id].userUpdateTime,
        });
        await scheduler.createOrReplaceJob({
          ...job,
          httpTarget: { ...job.httpTarget, oidcToken: { serviceAccountEmail: runtime } },
        });
        await run.setInvokerUpdate(project, service, [runtime]);
      } else if (spec.type === 'http') {
        await run.setInvokerCreate(project, service, ['public']);
      }
    }
    expect(sent).not.toHaveBeenCalled();
    await expect(
      run.setInvokerCreate(project, approval.invokers.syncClientUserSignal.service, ['public'])
    ).rejects.toThrow('unapproved CLI invoker operation');
    const client = new Client({ urlPrefix: 'https://run.googleapis.com', apiVersion: 'v2' });
    expect(() => client.request({ method: 'POST', path: '/unapproved:setIamPolicy' })).toThrow(
      'unapproved infrastructure write'
    );
    await policy.afterVerify();
    const writes = sent.mock.calls.map(([wire]) => wire).filter((wire) => wire.method !== 'GET');
    expect(writes.filter((wire) => wire.method === 'PATCH')).toHaveLength(8);
    for (const job of jobs.values()) {
      expect(job.httpTarget.oidcToken).toEqual({
        serviceAccountEmail: runtime,
        audience: job.httpTarget.uri,
      });
    }
    const iam = writes.filter((wire) => wire.method === 'POST');
    expect(iam).toHaveLength(12);
    for (const delta of Object.values(invokerPlan()) as { service: string; member: string }[]) {
      expect(iam).toContainEqual({
        method: 'POST',
        path: '/' + delta.service + ':setIamPolicy',
        body: {
          policy: {
            etag: 'read',
            version: 3,
            bindings: [{ role: 'roles/run.invoker', members: [delta.member] }],
          },
          updateMask: 'bindings,etag',
        },
      });
    }
  } finally {
    Client.prototype.request = originals.request;
    require('firebase-tools/lib/functions/artifacts').checkCleanupPolicy = originals.cleanup;
    require('firebase-tools/lib/deploy/functions/prompts').promptForFailurePolicies =
      originals.retry;
    gcf.generateUploadUrl = originals.upload;
    require('firebase-tools/lib/deploy/functions/build').resolveBackend = originals.resolve;
    scheduler.createOrReplaceJob = originals.createJob;
    scheduler.deleteJob = originals.deleteJob;
    run.setInvokerCreate = originals.createInvoker;
    run.setInvokerUpdate = originals.updateInvoker;
  }
});

describe('production manifest and pinned Firebase boundaries', () => {
  it('matches the audited fleet without the two retired Functions', () => {
    expect(ids).toHaveLength(67);
    expect(auditedIds).toEqual(Object.keys(stage).filter(notRetired));
    expect(auditedIds).toEqual(Object.keys(graph.exports).filter(notRetired));
    expect(ids.filter((id) => Object.hasOwn(prod, id))).toHaveLength(53);
    expect(
      [1, 2, 3, 4, 5].map((w) => auditedIds.filter((id) => graph.exports[id].wave === w).length)
    ).toEqual([1, 14, 7, 36, 7]);
    expect(graph.exports.queryLessonPricingSettingsReadModel.wave).toBe(1);
    expect(ids.filter((id) => functions[id].secret)).toHaveLength(40);
    expect(JSON.stringify(manifest)).not.toContain('ski-school-staging');
    for (const id of auditedIds) {
      const { serviceAccountEmail, revision, secretEnvironmentVariables, ...opts } = stage[id]
        .options as typeof stage.executeCanonicalCommand.options;
      expect(manifest.profiles[functions[id].profile]).toEqual({
        ...opts,
        // Raised after the audit, CA-PERF-05.
        ...(id === 'chatMessagesStream' && { availableMemory: '512Mi' }),
      });
      expect(functions[id].secret).toBe(Boolean(secretEnvironmentVariables));
      expect(serviceAccountEmail).toContain('staging');
      expect(revision).toBeTruthy();
    }
  });
  const id = 'bookingChatMedia';
  const spec = functions[id];
  const fn = () => ({
    name: nameOf(id),
    labels: { commit_sha: sha, commit_dirty: 'false' },
    environment: 'GEN_2',
    state: 'ACTIVE',
    buildConfig: { runtime: 'nodejs22', entryPoint: id, serviceAccount: builder },
    serviceConfig: {
      ...manifest.profiles[spec.profile],
      serviceAccountEmail: runtime,
      revision: id.toLowerCase() + '-00001-abc',
      secretEnvironmentVariables: spec.secret ? [manifest.secret] : [],
    },
  });
  it('accepts approved CREATE, PATCH and SKIP and rejects a different actual operation', () => {
    const a = fixture().approval;
    delete a.baseline.functions[id];
    a.operations[id] = 'CREATE';
    a.operations.chatMessagesStream = 'SKIP';
    validatePlan(a);
    const policy = makePolicy(a);
    const profile = manifest.profiles[spec.profile];
    const endpoint = {
      id,
      platform: 'gcfv2',
      codebase: 'default',
      project,
      region,
      entryPoint: id,
      runtime: 'nodejs22',
      labels: fn().labels,
      httpsTrigger: {},
      availableMemoryMb: 512,
      maxInstances: profile.maxInstanceCount,
      cpu: 1,
      concurrency: 1,
      timeoutSeconds: 120,
      secretEnvironmentVariables: fn().serviceConfig.secretEnvironmentVariables,
    };
    policy.endpoint(endpoint, 'create');
    expect(endpoint).toMatchObject({ serviceAccount: runtime });
    expect(() => policy.endpoint(endpoint, 'update')).toThrow('unapproved');
    expect(() =>
      policy.endpoint({ ...endpoint, serviceAccount: stage[id].revisionSA }, 'create')
    ).toThrow('foreign');
    expect(() =>
      createGuard(policy).guardedPayload(fn(), new Map([[nameOf(id), 'create']]), 'update')
    ).toThrow('unapproved');
    a.operations[id] = 'PATCH';
    expect(() => validatePlan(a)).toThrow();
  });
  it('blocks runtime, project secret, provenance and option drift', () => {
    checkConfig(fn(), id, sha);
    for (const overrides of [
      { serviceAccountEmail: '' },
      { serviceAccountEmail: stage[id].revisionSA },
      { serviceAccountEmail: prod[id].revisionSA },
      { timeoutSeconds: 12 },
      { secretEnvironmentVariables: [{ ...manifest.secret, projectId: 'other' }] },
    ]) {
      expect(() =>
        checkConfig({ ...fn(), serviceConfig: { ...fn().serviceConfig, ...overrides } }, id, sha)
      ).toThrow();
    }
    expect(() => checkConfig({ ...fn(), labels: {} }, id, sha)).toThrow();
    expect(() => checkConfig({ ...fn(), eventTrigger: {} }, id, sha)).toThrow();
    expect(() => checkJob({ name: 'other' }, 'scheduledDeliverDomainOutbox')).toThrow();
  });
  it('verifies even SKIP build, runtime and traffic through the shared verifier', async () => {
    const f = fn(),
      name = f.name,
      revision = f.serviceConfig.revision;
    const service =
      'projects/' + project + '/locations/' + region + '/services/' + id.toLowerCase();
    const ref = 'projects/' + number + '/locations/' + region + '/builds/abc-123';
    const run = {
      latestReadyRevision: service + '/revisions/' + revision,
      template: { serviceAccount: runtime },
      trafficStatuses: [{ revision, percent: 100 }],
    };
    const build = { name: ref, status: 'SUCCESS', serviceAccount: builder };
    const live = {
      name: run.latestReadyRevision,
      serviceAccount: runtime,
      labels: f.labels,
      containers: [
        {
          resources: { limits: { cpu: '1', memory: '512Mi' } },
          image:
            region +
            '-docker.pkg.dev/' +
            project +
            '/gcf-artifacts/example@sha256:' +
            'a'.repeat(64),
        },
      ],
    };
    const a = fixture().approval;
    a.operations[id] = 'SKIP';
    const policy = makePolicy(a, () => live);
    const verify = () =>
      createGuard({ ...policy, fleet: vi.fn() }).verifyDeployment(
        new Map([[name, 'skip']]),
        {
          functions: [
            {
              ...f,
              buildConfig: { ...f.buildConfig, build: ref },
              serviceConfig: { ...f.serviceConfig, service },
            },
          ],
          unreachable: [],
        },
        { readBuild: () => build, readRun: () => run }
      );
    await expect(verify()).resolves.toBeUndefined();
    const approvedRevision = run.latestReadyRevision;
    for (const wrongService of [
      serviceOf('optimizeImage'),
      service.replace(project, 'other-project'),
      service.replace(region, 'europe-west1'),
    ]) {
      run.latestReadyRevision = `${wrongService}/revisions/${revision}`;
      await expect(verify()).rejects.toThrow('unexpected revision');
    }
    run.latestReadyRevision = approvedRevision;
    // A refused update leaves a new label on the Function. The gate accepts it only when approved.
    const deployed = f.labels;
    f.labels = { ...deployed, commit_sha: 'f'.repeat(40) };
    await expect(verify()).rejects.toThrow('identity/provenance');
    a.baseline.functions[id].labelSha = 'f'.repeat(40);
    await expect(verify()).resolves.toBeUndefined();
    live.labels = f.labels;
    await expect(verify()).rejects.toThrow('revision/image mismatch');
    live.labels = f.labels = deployed;
    delete a.baseline.functions[id].labelSha;
    run.trafficStatuses[0].percent = 50;
    await expect(verify()).rejects.toThrow();
    run.trafficStatuses[0].percent = 100;
    build.serviceAccount = '';
    await expect(verify()).rejects.toThrow();
    build.serviceAccount = builder;
    // The API still reports the approved memory, the revision that serves traffic does not have it.
    build.serviceAccount = builder;
    live.containers[0].resources.limits.memory = '256Mi';
    await expect(verify()).rejects.toThrow(id + ' Cloud Run memory 256Mi');
    live.containers[0].resources.limits.memory = '512Mi';
    await expect(verify()).resolves.toBeUndefined();
    live.containers[0].image = 'wrong';
    await expect(verify()).rejects.toThrow('revision/image mismatch');
  });
});

describe('metadata gates with mocked read-only APIs', () => {
  const exercise = async (
    fault: string,
    scope: Scope = 'full',
    transitioning = false,
    absent: string[] = [],
    extra: string[] = [],
    skipped: string[] = [],
    memory: { api?: Record<string, string | undefined>; run?: Record<string, string> } = {}
  ) => {
    const runMemory = Object.fromEntries(
      Object.entries(memory.run ?? {}).map(([id, value]) => ['v2/' + serviceOf(id), value])
    );
    const manifestMemory = (path: string) => {
      const id = ids.find((x) => path === 'v2/' + serviceOf(x))!;
      return manifest.profiles[functions[id].profile].availableMemory;
    };
    const live = ids.filter((id) => !absent.includes(id));
    const f = transitioning ? initialFixture() : fixture(scope);
    const a = f.approval;
    const initialBaseline = transitioning ? initialFixture().approval.baseline : undefined;
    const identity = transitioning ? oldRuntime : runtime;
    const publicServices = manifest.initialCreates
      .filter((id) => functions[id].type === 'http')
      .map((id) => '/services/' + id.toLowerCase() + ':getIamPolicy');
    const database = 'projects/' + project + '/databases/(default)';
    if (fault === 'signal-create') {
      a.operations.syncClientUserSignal = 'CREATE';
      a.managed.syncClientUserSignal = 'eventarc:CREATE';
      delete a.baseline.functions.syncClientUserSignal;
    }
    if (fault === 'public-create') {
      a.operations.chatMessagesStream = 'CREATE';
      delete a.baseline.functions.chatMessagesStream;
    }
    if (fault === 'missing-live') a.baseline.indexes = [];
    if (fault === 'removed') a.baseline.indexes.push('other');
    const { liveGate } = await import('../../scripts/productionRelease.mjs');
    const get = vi.fn(async (service: string, path: string) => {
      switch (service) {
        case 'cloudresourcemanager':
          return { projectId: project, projectNumber: number };
        case 'firebasehosting': {
          const site = path.split('/')[2];
          return {
            releases: [
              {
                version: {
                  name: 'sites/' + site + '/versions/' + a.baseline.hosting[site],
                  status: 'FINALIZED',
                },
              },
            ],
          };
        }
        case 'firebaserules':
          return {
            rulesetName: path.endsWith('cloud.firestore')
              ? a.baseline.rules.firestore
              : a.baseline.rules.storage,
          };
        case 'iam':
          return path.includes('/roles/')
            ? { includedPermissions: [...manifest.role.permissions] }
            : {
                email: path.split('/').at(-1),
                disabled: !!fault && path.includes('-' + fault + '@'),
              };
        case 'secretmanager':
          return { state: fault === 'secret' ? 'DISABLED' : 'ENABLED' };
        case 'firestore':
          if (path === 'v1/' + database)
            return {
              name: database,
              locationId: 'eur3',
              pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED',
              deleteProtectionState: 'DELETE_PROTECTION_ENABLED',
              earliestVersionTime: new Date(Date.now() - 86400000).toISOString(),
            };
          if (path.includes('/backups'))
            return {
              backups:
                fault === 'backup'
                  ? []
                  : [
                      {
                        database,
                        state: 'READY',
                        snapshotTime: new Date(Date.now() - 3600000).toISOString(),
                        expireTime: new Date(Date.now() + 3600000).toISOString(),
                      },
                    ],
            };
          return {
            indexes:
              fault === 'missing-live'
                ? []
                : [
                    {
                      name: a.baseline.indexes[0],
                      state: fault === 'index' ? 'CREATING' : 'READY',
                      queryScope: 'COLLECTION',
                      fields: [
                        { fieldPath: 'isHomework', order: 'ASCENDING' },
                        { fieldPath: 'timestamp', order: 'DESCENDING' },
                        { fieldPath: '__name__', order: 'DESCENDING' },
                      ],
                    },
                  ],
          };
        case 'cloudscheduler':
          return {
            jobs: live.flatMap((id) => {
              const x = functions[id];
              if (x.type !== 'scheduler' || !('schedule' in x)) return [];
              return [
                {
                  name:
                    'projects/' +
                    project +
                    '/locations/' +
                    region +
                    '/jobs/firebase-schedule-' +
                    id +
                    '-' +
                    region,
                  schedule: fault === 'job' ? 'every minute' : x.schedule,
                  timeZone: x.timeZone,
                  state: 'ENABLED',
                  userUpdateTime: initialBaseline?.jobs[id]?.userUpdateTime,
                  attemptDeadline: '180s',
                  httpTarget: {
                    uri: x.uri,
                    httpMethod: 'POST',
                    oidcToken: {
                      serviceAccountEmail: fault === 'legacy scheduler' ? oldRuntime : identity,
                      ...(transitioning && { audience: x.uri }),
                    },
                  },
                },
              ];
            }),
          };
        case 'eventarc':
          return {
            triggers: live.flatMap((id) => {
              const x = functions[id];
              if (!('document' in x) || (transitioning && a.operations[id] === 'CREATE')) return [];
              return [
                {
                  name: 'projects/' + project + '/locations/eur3/triggers/' + id,
                  uid: 'uid-' + id,
                  serviceAccount: identity,
                  destination: { cloudFunction: nameOf(id) },
                  transport: { pubsub: { topic: 'projects/' + project + '/topics/t' } },
                  ...initialBaseline?.events[id],
                  ...(fault === 'trigger replacement' && { uid: 'wrong' }),
                  eventFilters: [
                    { attribute: 'type', value: x.eventType },
                    { attribute: 'database', value: '(default)' },
                    { attribute: 'namespace', value: '(default)' },
                    {
                      attribute: 'document',
                      operator: 'match-path-pattern',
                      value: fault === 'event' ? 'wrong' : x.document,
                    },
                  ],
                },
              ];
            }),
          };
        case 'cloudfunctions':
          return {
            functions: [...live, ...(extra as typeof live)]
              .filter((id) => a.operations[id] !== 'CREATE')
              .map((id) => {
                const x = functions[id] ?? { type: 'http', profile: 2 };
                return {
                  name: nameOf(id),
                  state: 'ACTIVE',
                  environment: 'GEN_2',
                  updateTime: '2026-11-17T21:22:45Z',
                  buildConfig: {
                    entryPoint: id,
                    runtime: 'nodejs22',
                    serviceAccount:
                      transitioning && fault !== 'builder'
                        ? oldBuilder
                        : fault === 'compute'
                          ? prod.bookingChatMedia.serviceAccount
                          : builder,
                  },
                  labels: {
                    commit_sha: sha,
                    commit_dirty: 'false',
                    'deployment-scheduled': String(x.type === 'scheduler'),
                  },
                  serviceConfig: {
                    ...manifest.profiles[x.profile],
                    service: serviceOf(id),
                    ...(transitioning &&
                      id === 'optimizeImage' && { maxInstanceRequestConcurrency: 80 }),
                    ...(fault === 'old memory of ' + id && { availableMemory: '256Mi' }),
                    ...(memory.api && id in memory.api && { availableMemory: memory.api[id] }),
                    serviceAccountEmail: identity,
                    revision: fault === 'revision' ? 'changed' : a.baseline.functions[id]?.revision,
                    secretEnvironmentVariables: x.secret ? [manifest.secret] : [],
                  },
                  eventTrigger:
                    'document' in x
                      ? {
                          eventType: x.eventType,
                          serviceAccountEmail: identity,
                          trigger:
                            initialBaseline?.events[id]?.name ??
                            'projects/' + project + '/locations/eur3/triggers/' + id,
                          pubsubTopic:
                            initialBaseline?.events[id]?.transport.pubsub.topic ??
                            'projects/' + project + '/topics/t',
                          triggerRegion: 'eur3',
                          retryPolicy: 'RETRY_POLICY_RETRY',
                          eventFilters: [
                            { attribute: 'namespace', value: '(default)' },
                            { attribute: 'database', value: '(default)' },
                            {
                              attribute: 'document',
                              value: x.document,
                              operator: 'match-path-pattern',
                            },
                          ],
                        }
                      : undefined,
                };
              }),
          };
        case 'run':
          return path.includes(':getIamPolicy')
            ? {
                etag: 'service-policy',
                bindings: [
                  {
                    role: 'roles/run.invoker',
                    members: [
                      fault === 'public managed service' ||
                      (publicServices.some((service) => path.includes(service)) &&
                        fault !== 'missing public invoker')
                        ? 'allUsers'
                        : 'serviceAccount:' + runtime,
                    ],
                  },
                ],
              }
            : {
                name: path.slice(3),
                template: {
                  containers: [
                    {
                      resources: {
                        limits: { memory: runMemory[path] ?? manifestMemory(path) },
                      },
                    },
                  ],
                },
              };
        default:
          throw new Error('unmocked API');
      }
    });
    if (absent.length || extra.length || skipped.length) {
      // The planned release scope of CA-OPS-01, which has no npm key of its own here.
      a.scope = 'release' as Scope;
      for (const id of skipped) a.operations[id as (typeof ids)[number]] = 'SKIP';
      await liveGate(a, { get, principal: 'test' }, null, {});
      return { result: undefined as never, f };
    }
    const result = await runReleaseCommand(f.script.split(' '), {
      ...f.options,
      production: {
        ...f.options.production,
        liveGate,
        reader: () => ({
          get,
          principal: 'test',
          projectPolicy: () => ({
            etag:
              fault === 'IAM drift'
                ? 'changed'
                : (initialBaseline?.projectIamEtag ?? a.baseline.projectIamEtag),
          }),
        }),
      },
      spawnDeploy: f.spawnDeploy.mockReturnValue({ status: 1 }),
    });
    return { result, f };
  };
  it.each([
    'runtime',
    'build',
    'secret',
    'index',
    'missing-live',
    'removed',
    'public-create',
    'signal-create',
    'compute',
    'event',
    'job',
    'revision',
  ])('rejects %s drift before builds', async (fault) => {
    const { f, result } = await exercise(fault);
    if (fault === 'signal-create')
      expect(result.report.reason).toContain('initial managed service transition');
    if (fault === 'public-create') expect(result.report.reason).toContain('post-create invoker');
    if (fault === 'missing-live' || fault === 'removed')
      expect(result.report.reason).toContain('LIVE index');
    expect(result.report.status).toBe('PRECONDITION_FAILED');
    expect(f.spawnDeploy).not.toHaveBeenCalled();
  });
  it.each(['hosting', 'rules', 'functions'] as const)(
    'blocks Compute default before %s writes',
    async (scope) => {
      const { result, f } = await exercise('compute', scope);
      expect(result.report.reason).toContain('identity transition');
      expect(f.spawnDeploy).not.toHaveBeenCalled();
    }
  );
  it.each(['hosting', 'rules'] as const)(
    'keeps a planned %s release possible until the pinned Functions are created',
    async (scope) => {
      // With no transition pinned a missing Function is a wrong fleet for every release.
      await expect(exercise('', scope, false, addedAfterAudit)).rejects.toThrow(
        'initial fleet transition required'
      );
      pinTransition(CA_PERF_02);
      onTestFinished(() => pinTransition(REPOSITORY_TRANSITION));
      await expect(exercise('', scope, false, addedAfterAudit)).resolves.toBeDefined();
      // Half of the addition is an interrupted transition, any other gap is a wrong fleet.
      for (const id of addedAfterAudit)
        await expect(exercise('', scope, false, [id])).rejects.toThrow('interrupted transition');
      await expect(
        exercise('', scope, false, [...addedAfterAudit, 'optimizeImage'])
      ).rejects.toThrow('initial fleet transition required');
      await expect(
        exercise('public managed service', scope, false, addedAfterAudit)
      ).rejects.toThrow('unexpected public IAM binding');
    }
  );
  it.each(['hosting', 'rules'] as const)(
    'keeps a planned %s release possible until the retired Functions are deleted',
    async (scope) => {
      // Without a pin the two are strangers like any other.
      await expect(exercise('', scope, false, [], retiredAfterAudit)).rejects.toThrow(
        'initial fleet transition required'
      );
      pinRetirement(CA_ARCH_01);
      onTestFinished(() => pinRetirement(REPOSITORY_RETIREMENT));
      await expect(exercise('', scope, false, [], retiredAfterAudit)).resolves.toBeDefined();
      for (const id of retiredAfterAudit)
        await expect(exercise('', scope, false, [], [id])).rejects.toThrow('interrupted deletion');
      for (const wrong of [['strayFunction'], [...retiredAfterAudit, 'strayFunction']])
        await expect(exercise('', scope, false, [], wrong)).rejects.toThrow(
          'initial fleet transition required'
        );
      // One stranger must not hide behind one missing Function.
      await expect(
        exercise('', scope, false, ['optimizeImage'], ['strayFunction'])
      ).rejects.toThrow('initial fleet transition required');
    }
  );
  it('accepts the old memory of the pinned Function alone, and only while it is pinned', async () => {
    onTestFinished(() => pinResize(REPOSITORY_RESIZE));
    pinResize(CHAT_STREAM_MEMORY);
    const { result } = await exercise('old memory of chatMessagesStream');
    expect(result.report).toMatchObject({ status: 'BUILD_FAILED', completed: ['preflight'] });
    const other = await exercise('old memory of optimizeImage');
    expect(other.result.report.status).toBe('PRECONDITION_FAILED');
    expect(other.result.report.reason).toContain('optimizeImage availableMemory');
    pinResize(null);
    const unpinned = await exercise('old memory of chatMessagesStream');
    expect(unpinned.result.report.status).toBe('PRECONDITION_FAILED');
    expect(unpinned.result.report.reason).toContain('chatMessagesStream availableMemory');
    expect(unpinned.f.spawnDeploy).not.toHaveBeenCalled();
  });
  it.each(['256Mi', '128Mi', '1Gi', undefined])(
    'refuses %s for chatMessagesStream with the pins of the repository',
    async (value) => {
      const api = { chatMessagesStream: value };
      const { result, f } = await exercise('', 'functions', false, [], [], [], { api });
      expect(result.report.status).toBe('PRECONDITION_FAILED');
      expect(result.report.reason).toContain('chatMessagesStream availableMemory');
      expect(f.spawnDeploy).not.toHaveBeenCalled();
      // The release that leaves the stream alone refuses it too: it would confirm the drift.
      await expect(
        exercise('', 'functions', false, [], [], ['chatMessagesStream'], { api })
      ).rejects.toThrow('chatMessagesStream availableMemory');
    }
  );
  it.each(['functions', 'hosting', 'rules'] as const)(
    'refuses a memory changed directly in Cloud Run before %s writes',
    async (scope) => {
      const run = { chatMessagesStream: '256Mi' };
      const { result, f } = await exercise('', scope, false, [], [], [], { run });
      expect(result.report.status).toBe('PRECONDITION_FAILED');
      expect(result.report.reason).toContain('chatMessagesStream Cloud Run memory 256Mi');
      expect(f.spawnDeploy).not.toHaveBeenCalled();
      // The pinned transition accepts the old value there as well.
      onTestFinished(() => pinResize(REPOSITORY_RESIZE));
      pinResize(CHAT_STREAM_MEMORY);
      const pinned = await exercise('', scope, false, [], [], [], { run });
      // The gate passed: only the mocked build or deploy command failed.
      expect(pinned.result.report.status).toMatch(/^(BUILD|DEPLOYMENT)_FAILED$/);
    }
  );
  it.each(['hosting', 'rules'] as const)(
    'leaves the memory the Functions API reports to the releases that write Functions (%s)',
    async (scope) => {
      const api = { chatMessagesStream: '256Mi' };
      const { result } = await exercise('', scope, false, [], [], [], { api });
      expect(result.report.reason ?? '').not.toContain('availableMemory');
      expect(result.report.status).toMatch(/^(BUILD|DEPLOYMENT)_FAILED$/);
    }
  );
  it('accepts the complete baseline and stops at failed local build', async () => {
    const { result } = await exercise('');
    expect(result.report).toMatchObject({ status: 'BUILD_FAILED', completed: ['preflight'] });
  });
  it.each(['hosting', 'rules', 'full'] as const)(
    'blocks %s when the initial managed transition is incomplete',
    async (scope) => {
      for (const fault of [
        'missing public invoker',
        'legacy scheduler',
        'public managed service',
      ]) {
        const { result, f } = await exercise(fault, scope);
        expect(result.report.status).toBe('PRECONDITION_FAILED');
        expect(f.spawnDeploy).not.toHaveBeenCalled();
      }
    }
  );
  it('accepts the accepted post-Functions snapshot for completion and stops at failed local build', async () => {
    const { result, f } = await exercise('', 'completion');
    expect(result.report).toMatchObject({ status: 'BUILD_FAILED', completed: ['preflight'] });
    expect(f.spawnDeploy.mock.calls.map(([c]) => c)).toEqual(['npm run build:prod']);
  });
  it.each([
    ['revision', 'completion Functions drift'],
    ['trigger replacement', 'completion Eventarc drift'],
    ['IAM drift', 'project IAM baseline changed'],
    ['compute', 'identity transition'],
    ['legacy scheduler', ''],
    ['public managed service', ''],
  ])('blocks completion on %s before any write', async (fault, reason) => {
    const { result, f } = await exercise(fault, 'completion');
    expect(result.report.status).toBe('PRECONDITION_FAILED');
    expect(result.report.reason).toContain(reason);
    expect(f.spawnDeploy).not.toHaveBeenCalled();
  });
  it('accepts the exact initial legacy fleet with project IAM and managed service prerequisites', async () => {
    const { result } = await exercise('', 'full', true);
    expect(result.report).toMatchObject({ status: 'BUILD_FAILED', completed: ['preflight'] });
  });
  it.each([
    'backup',
    'index',
    'builder',
    'job',
    'trigger replacement',
    'public managed service',
    'IAM drift',
  ])('rejects initial %s before the first build', async (fault) => {
    const { result, f } = await exercise(fault, 'full', true);
    expect(result.report.status).toBe('PRECONDITION_FAILED');
    expect(f.spawnDeploy).not.toHaveBeenCalled();
  });
});

describe('Production Service Usage exception', () => {
  const { identityGuard } = require('../../scripts/productionServiceIdentity.cjs');
  const { check } = require('../../scripts/productionFunctions.cjs');
  const { Client } = require('firebase-tools/lib/apiv2');
  const client = new Client({
    urlPrefix: 'https://serviceusage.googleapis.com',
    apiVersion: 'v1beta1',
  });
  const agents = ['pubsub', 'eventarc'].map((service, i) => ({
    service,
    uniqueId: String(i + 1),
    email: `service-${number}@gcp-sa-${service}.iam.gserviceaccount.com`,
    path: `projects/${number}/services/${service}.googleapis.com:generateServiceIdentity`,
  }));
  const post = (i: number) => ({
    method: 'POST',
    path: agents[i].path,
    headers: { 'x-goog-user-project': number },
    body: {},
  });
  it.each(['initial', 'normal'])('requires exact explicit scope even for %s', (mode) => {
    const a = mode === 'initial' ? initialFixture().approval : fixture('functions').approval;
    const exact = agents.map(({ path }) => 'POST /v1beta1/' + path);
    expect(a.serviceIdentityOperations).toEqual(exact);
    for (const change of [
      { projectNumber: '1' },
      { serviceIdentityWithoutHistoricalUniqueId: undefined },
      { serviceIdentityWithoutHistoricalUniqueId: [] },
      { baseline: { ...a.baseline, serviceAgentUniqueIds: { [agents[0].email]: '1' } } },
    ])
      expect(() => validatePlan({ ...a, ...change })).toThrow(/Service Usage/);
    for (const scope of [
      undefined,
      [],
      exact.slice(0, 1),
      [...exact, exact[0]],
      [exact[1], exact[0]],
    ]) {
      expect(() => validatePlan({ ...a, serviceIdentityOperations: scope })).toThrow(
        /Service Usage/
      );
    }
    expect(() =>
      validatePlan({ ...fixture('hosting').approval, serviceIdentityOperations: exact })
    ).toThrow();
  });
  it('rejects other projects, services, methods, query, body, headers, origins and versions before transport', () => {
    const guard = identityGuard(initialFixture().approval, check, vi.fn());
    const valid = post(0);
    for (const change of [
      { path: valid.path.replace(number, '100') },
      { path: valid.path.replace('pubsub', 'run') },
      { path: valid.path + '?alt=json' },
      { path: '/' + valid.path },
      { method: 'DELETE' },
      { headers: {} },
      { body: { extra: true } },
      { queryParams: {} },
      { redirect: 'follow' },
    ])
      expect(() => guard.send(client, { ...valid, ...change }, vi.fn())).toThrow(/unexpected/);
    for (const change of [
      { apiVersion: 'v1' },
      { urlPrefix: 'https://example.invalid' },
      { auth: false },
    ]) {
      expect(() => guard.send(new Client({ ...client.opts, ...change }), valid, vi.fn())).toThrow(
        /unexpected/
      );
    }
    expect(() => guard.complete()).toThrow(/incomplete/);
  });
  it.each([
    'ok',
    'known',
    'partial history',
    'duplicate',
    'invalid',
    'missing',
    'disabled',
    'wrong API',
    '403',
    'extra member',
    'duplicate binding',
    'missing binding',
    'conditional',
    'before etag',
    'after etag',
    'after binding',
    'between calls',
    'expired',
    'expired during check',
    'expired in flight',
    'pending',
    'error',
    'wrong response',
    'wrong id',
    'wrong type',
    'HTTP error',
    'timeout',
  ])('serializes and verifies live results (%s)', async (fault) => {
    const a = initialFixture().approval;
    if (['known', 'partial history', 'wrong id'].includes(fault)) {
      const known = agents.slice(0, fault === 'partial history' ? 1 : 2);
      a.baseline.serviceAgentUniqueIds = Object.fromEntries(
        known.map((x) => [x.email, x.uniqueId])
      );
      a.serviceIdentityWithoutHistoricalUniqueId = agents.slice(known.length).map((x) => x.email);
    }
    const evidence = vi.spyOn(console, 'error').mockImplementation(() => {});
    const guard = identityGuard(a, check, vi.fn());
    let snapshots = 0;
    const read = vi.spyOn(Client.prototype, 'request').mockImplementation((...args: unknown[]) => {
      const { method, path } = args[0] as { method: string; path: string };
      if (method === 'POST') {
        expect(path).toBe('projects/' + project + ':getIamPolicy');
        snapshots++;
        const bindings = agents.map((x) => ({
          role: 'roles/' + x.service + '.serviceAgent',
          members: ['serviceAccount:' + x.email],
        }));
        if (fault === 'missing binding') bindings.pop();
        if (fault === 'extra member') bindings[0].members.push('allUsers');
        if (fault === 'duplicate binding') bindings.push(bindings[1]);
        if (fault === 'conditional') Object.assign(bindings[1], { condition: {} });
        if (fault === 'after binding' && snapshots === 2) bindings[0].members.push('allUsers');
        if (fault === 'between calls' && snapshots === 3) bindings.reverse();
        const etag =
          fault === 'before etag' || (fault === 'after etag' && snapshots === 2)
            ? 'changed'
            : a.baseline.projectIamEtag;
        return { body: { etag, bindings } };
      }
      expect(method).toBe('GET');
      expect(agents.map((x) => x.path.split(':')[0])).toContain(path);
      if (fault === '403') throw Error('403');
      if (fault === 'expired during check') a.expiresAt = '2000-01-01';
      return {
        body:
          fault === 'missing'
            ? {}
            : {
                name: fault === 'wrong API' ? 'other' : path,
                state: fault === 'disabled' ? 'DISABLED' : 'ENABLED',
              },
      };
    });
    const send = vi.fn(async (options: ReturnType<typeof post>) => {
      const i = agents.findIndex((x) => x.path === options.path);
      expect(options).toEqual({ ...post(i), retries: 0, redirect: 'error' });
      if (fault === 'timeout') throw Error('timeout');
      if (fault === 'expired in flight') a.expiresAt = '2000-01-01';
      return {
        status: fault === 'HTTP error' ? 500 : 200,
        body: {
          name: 'operations/finished.DONE_OPERATION',
          done: fault !== 'pending',
          ...(fault === 'error' ? { error: { code: 1 } } : {}),
          response: {
            '@type':
              fault === 'wrong type'
                ? 'other'
                : 'type.googleapis.com/google.api.serviceusage.v1beta1.ServiceIdentity',
            email: fault === 'wrong response' ? agents[1].email : agents[i].email,
            uniqueId:
              fault === 'wrong id'
                ? '999'
                : fault === 'duplicate'
                  ? '1'
                  : fault === 'invalid'
                    ? '0'
                    : agents[i].uniqueId,
          },
        },
      };
    });
    try {
      if (fault === 'expired') {
        a.expiresAt = '2000-01-01';
        expect(() => guard.send(client, post(0), send)).toThrow(/expired/);
        expect(read).not.toHaveBeenCalled();
        return;
      }
      const result = Promise.allSettled([
        guard.send(client, post(0), send),
        guard.send(client, post(1), send),
      ]);
      expect(() => guard.send(client, post(0), send)).toThrow();
      const statuses = (await result).map((r) => r.status);
      if (['ok', 'known', 'partial history'].includes(fault)) {
        expect(statuses).toEqual(['fulfilled', 'fulfilled']);
        expect(send).toHaveBeenCalledTimes(2);
        expect(snapshots).toBe(4);
        guard.complete();
      } else {
        expect(statuses[1]).toBe('rejected');
        expect(() => guard.complete()).toThrow();
        expect(send).toHaveBeenCalledTimes(
          [
            'missing',
            'disabled',
            'wrong API',
            '403',
            'extra member',
            'duplicate binding',
            'missing binding',
            'conditional',
            'before etag',
            'expired during check',
          ].includes(fault)
            ? 0
            : fault === 'duplicate'
              ? 2
              : 1
        );
        if (fault === 'after etag' || fault === 'after binding') {
          expect(JSON.parse(evidence.mock.calls[0][0])).toMatchObject({
            status: 200,
            body: { response: { email: agents[0].email, uniqueId: '1' } },
          });
        }
        if (fault === 'timeout' || fault === 'expired in flight') expect(snapshots).toBe(2);
      }
    } finally {
      evidence.mockRestore();
      read.mockRestore();
    }
  });
});

it('guards the pinned SDK upload, CREATE/PATCH payloads, and unapproved API writes without a network client', async () => {
  const scheduler = require('firebase-tools/lib/gcp/cloudscheduler');
  const run = require('firebase-tools/lib/gcp/run');
  const build = require('firebase-tools/lib/deploy/functions/build');
  const { Client } = require('firebase-tools/lib/apiv2');
  const originals = {
    request: Client.prototype.request,
    cleanup: require('firebase-tools/lib/functions/artifacts').checkCleanupPolicy,
    resolve: build.resolveBackend,
    generate: gcf.generateUploadUrl,
    remove: scheduler.deleteJob,
    send: scheduler.createOrReplaceJob,
    updateInvoker: run.setInvokerUpdate,
  };
  const source = {
    object: 'release.zip',
    bucket: 'gcf-v2-uploads-' + number + '.' + region + '.cloudfunctions.appspot.com',
  };
  const a = fixture().approval;
  const first = 'bookingChatMedia';
  const second = 'chatMessagesStream';
  const scheduled = 'scheduledExpireGuestLessonReservations';
  const service = `projects/${project}/locations/${region}/services/${scheduled.toLowerCase()}`;
  a.operations[first] = 'CREATE';
  delete a.baseline.functions[first];
  const policy = makePolicy(a);
  const guard = createGuard(policy);
  const approved = new Map([
    [nameOf(first), 'create'],
    [nameOf(second), 'update'],
    [nameOf(scheduled), 'update'],
  ]);
  try {
    const request = vi.fn(async ({ path }) => ({
      body: path.endsWith(':getIamPolicy')
        ? {
            etag: 'policy',
            bindings: [
              {
                role: 'roles/run.invoker',
                members: ['serviceAccount:' + runtime, 'serviceAccount:' + oldRuntime],
              },
            ],
          }
        : { name: service },
    }));
    Client.prototype.request = request;
    gcf.generateUploadUrl = async () => ({
      storageSource: source,
      uploadUrl: 'https://storage.googleapis.com/test',
    });
    const resolved = { id: first, project, region };
    build.resolveBackend = async () => ({
      backend: { endpoints: { [region]: { [first]: resolved } } },
    });
    policy.install();
    await build.resolveBackend();
    expect(resolved).toMatchObject({ serviceAccount: runtime, timeoutSeconds: 60 });
    await gcf.generateUploadUrl(project, region);
    for (const id of [first, second, scheduled] as const) {
      const spec = functions[id];
      const fn = {
        name: nameOf(id),
        labels: {
          commit_sha: sha,
          commit_dirty: 'false',
          ...(id === scheduled && { 'deployment-scheduled': 'true' }),
        },
        serviceConfig: {
          ...manifest.profiles[spec.profile],
          serviceAccountEmail: runtime,
          secretEnvironmentVariables: spec.secret ? [manifest.secret] : [],
        },
        buildConfig: { entryPoint: id, runtime: manifest.node, source: { storageSource: source } },
      };
      const operation = id === first ? 'create' : 'update';
      expect(() =>
        guard.guardedPayload(
          { ...fn, buildConfig: { ...fn.buildConfig, serviceAccount: stage[id].serviceAccount } },
          approved,
          operation
        )
      ).toThrow();
      expect(() =>
        guard.guardedPayload(
          {
            ...fn,
            buildConfig: {
              ...fn.buildConfig,
              source: { storageSource: { ...source, object: 'other' } },
            },
          },
          approved,
          operation
        )
      ).toThrow();
      expect(guard.guardedPayload(fn, approved, operation).buildConfig.serviceAccount).toBe(
        builder
      );
      expect(() => guard.guardedPayload(fn, approved, operation)).toThrow();
    }
    const client = new Client({ urlPrefix: 'https://serviceusage.googleapis.com' });
    expect(() => client.post('/target:enable', {})).toThrow();
    expect(() => client.post('/target:batchEnable', {})).toThrow();
    expect(() => client.delete('/target')).toThrow();
    expect(() => client.post('/target:generateServiceIdentity', {})).toThrow();
    const iam = new Client({ urlPrefix: 'https://iam.googleapis.com', apiVersion: 'v1' });
    expect(() =>
      iam.post('projects/' + project + '/serviceAccounts/' + runtime + '/keys', {})
    ).toThrow();
    expect(() =>
      new Client({ urlPrefix: 'https://unknown.googleapis.com' }).post('unknown', {})
    ).toThrow();
    expect(() => client.post('/target:setIamPolicy', {})).toThrow();
    expect(() => scheduler.deleteJob('job')).toThrow();
    expect(request).not.toHaveBeenCalled();
    await expect(run.setInvokerUpdate(project, service, [runtime])).resolves.toBeUndefined();
    expect(request.mock.calls).toHaveLength(2);
    expect(request.mock.calls.every(([options]) => options.method === 'GET')).toBe(true);
  } finally {
    Client.prototype.request = originals.request;
    require('firebase-tools/lib/functions/artifacts').checkCleanupPolicy = originals.cleanup;
    gcf.generateUploadUrl = originals.generate;
    build.resolveBackend = originals.resolve;
    scheduler.deleteJob = originals.remove;
    scheduler.createOrReplaceJob = originals.send;
    run.setInvokerUpdate = originals.updateInvoker;
  }
});

it('reports partial Functions writes without continuing to Rules', async () => {
  const f = fixture();
  f.spawnDeploy.mockImplementation((cmd) => ({
    status: cmd.includes('productionFunctions') ? 1 : 0,
  }));
  const outcome = await runReleaseCommand(f.script.split(' '), {
    ...f.options,
    production: {
      ...f.options.production,
      liveGate: (_a: unknown, _r: unknown, phase: string, report: { changed: string[] }) => {
        if (phase === 'functions') {
          report.changed = [ids[0]];
          throw new Error('fleet drift');
        }
      },
    },
  });
  expect(outcome.report).toMatchObject({
    status: 'PARTIAL_DEPLOYMENT',
    changed: [ids[0]],
    drift: 'fleet drift',
  });
  expect(outcome.report.unchanged).toHaveLength(ids.length - 1);
  expect(f.spawnDeploy).toHaveBeenCalledTimes(3);
});
it('rejects a production environment on the staging path', async () => {
  const spawnDeploy = vi.fn();
  const result = await runReleaseCommand(pkg.scripts['deploy:staging'].split(' '), {
    env: { VITE_FIREBASE_PROJECT_ID: project },
    spawnDeploy,
  });
  expect(result.exitCode).toBe(2);
  expect(spawnDeploy).not.toHaveBeenCalled();
});

it('binds the external approval and each evidence file to this candidate and baseline', async () => {
  const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'release-approval-'));
  const files: string[] = [];
  const write = (key: string, body: string) => {
    const path = join(dir, key + '.json');
    writeFileSync(path, body);
    files.push(path);
    return path;
  };
  try {
    const a = fixture().approval;
    const evidence = Object.fromEntries(
      Object.entries(a.evidence).map(([kind, entry]) => {
        const record = JSON.stringify({
          ...entry,
          kind,
          project,
          scope: a.scope,
          sha,
          phases: a.phases,
          manifestHash: a.manifestHash,
          baselineHash: digest(JSON.stringify(a.baseline)),
        });
        write(kind, record);
        return [kind, { ...entry, digest: digest(record) }];
      })
    );
    const body = JSON.stringify({ ...a, evidence });
    const env = {
      CARVE_PRODUCTION_APPROVAL: write('approval', body),
      CARVE_APPROVAL_SHA256: digest(body),
    };
    expect(readApproval(env)).toMatchObject({ project, sha });
    const f = fixture();
    const { local, reader, checkArtifact, liveGate } = f.options.production;
    const run = () =>
      runReleaseCommand(f.script.split(' '), {
        ...f.options,
        env,
        production: { local, reader, checkArtifact, liveGate },
      });
    writeFileSync(env.CARVE_PRODUCTION_APPROVAL, body + ' ');
    expect((await run()).report.reason).toContain('digest');
    expect(f.spawnDeploy).not.toHaveBeenCalled();
    writeFileSync(env.CARVE_PRODUCTION_APPROVAL, body);
    liveGate
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        writeFileSync(env.CARVE_PRODUCTION_APPROVAL, body + ' ');
      });
    expect((await run()).report.reason).toContain('digest');
    expect(f.spawnDeploy.mock.calls.map(([cmd]) => cmd)).toEqual([
      'npm run build:functions',
      'npm run build:prod',
    ]);
    writeFileSync(env.CARVE_PRODUCTION_APPROVAL, body);
    expect((await run()).verified).toBe(true);
    writeFileSync(join(dir, 'iam.json'), '{}');
    expect(() => readApproval(env)).toThrow('digest');
  } finally {
    for (const path of files) unlinkSync(path);
    rmdirSync(dir);
  }
});
it('rejects a different baked SHA even if the approved values occur in a comment', () => {
  const ts = require('typescript');
  const source = renderFunctionsProvenanceModule({
    commitSha: sha,
    dirty: false,
    buildTimestamp: '2026-12-12T01:00:00.000Z',
  });
  const compiled = ts.transpileModule(source, {
    fileName: 'deploymentProvenance.ts',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      sourceMap: true,
    },
  }).outputText;
  verifyCompiledProvenance(source, compiled, sha);
  const other =
    compiled.replace(sha, 'a'.repeat(40)) + "\n// commitSha: '" + sha + "', dirty: false";
  expect(() => verifyCompiledProvenance(source, other, sha)).toThrow('Functions artifact');
  expect(() =>
    verifyCompiledProvenance(source.replace(sha, 'a'.repeat(40)), compiled, sha)
  ).toThrow('source provenance');
});

it('accepts only a bundle that carries the approved commit, clean and from the same build', () => {
  const buildTimestamp = '2026-12-12T01:00:00.000Z';
  const source = renderFunctionsProvenanceModule({ commitSha: sha, dirty: false, buildTimestamp });
  const baked = (commit: string, time = buildTimestamp, dirty = 'false') =>
    `var A={commitSha:"${commit}",buildTimestamp:"${time}",dirty:${dirty}};`;
  verifyBundledProvenance(source, baked(sha), sha);
  for (const bundle of [
    '',
    baked('a'.repeat(40)),
    baked(sha, '2026-12-11T01:00:00.000Z'),
    baked(sha, buildTimestamp, 'true'),
    baked(sha) + baked('a'.repeat(40)),
  ])
    expect(() => verifyBundledProvenance(source, bundle, sha)).toThrow('Functions bundle');
});

it('checks pinned CREATE invoker calls for the entire 12-function transition without sending requests', async () => {
  const { Client } = require('firebase-tools/lib/apiv2');
  const poller = require('firebase-tools/lib/operation-poller');
  const execute = { run: async (fn: () => unknown) => fn() };
  const fake = {
    sources: { default: { storage: { bucket: 'mock', object: 'release' } } },
    executor: execute,
    functionExecutor: execute,
  };
  const create = vi.spyOn(gcf, 'createFunction').mockResolvedValue({ name: 'mock' });
  const poll = vi.spyOn(poller, 'pollOperation');
  const request = vi.spyOn(Client.prototype, 'request').mockResolvedValue({ body: {} });
  try {
    const targets = auditedIds.filter((id) => graph.exports[id].action === 'CREATE');
    expect(targets).toHaveLength(12);
    expect(manifest.initialCreates).toEqual(targets);
    for (const id of targets) {
      const spec = functions[id];
      const service =
        'projects/' + project + '/locations/' + region + '/services/' + id.toLowerCase();
      poll.mockResolvedValueOnce({ serviceConfig: { service } });
      const trigger =
        'document' in spec
          ? {
              eventTrigger: {
                eventType: spec.eventType,
                region: 'eur3',
                eventFilters: { database: '(default)', namespace: '(default)' },
                eventFilterPathPatterns: { document: spec.document },
                retry: true,
              },
            }
          : ['protectedImages', 'chatMessagesStream'].includes(id)
            ? { httpsTrigger: {} }
            : { callableTrigger: {} };
      await Fabricator.prototype.createV2Function.call(
        fake,
        {
          ...trigger,
          id,
          codebase: 'default',
          project,
          region,
          platform: 'gcfv2',
          entryPoint: id,
          runtime: 'nodejs22',
          serviceAccount: runtime,
        },
        { withToken: execute.run }
      );
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: nameOf(id) }));
      if (spec.type === 'eventarc') {
        expect(request).not.toHaveBeenCalled();
        expect(create.mock.calls.at(-1)?.[0]).toMatchObject({
          eventTrigger: { serviceAccountEmail: runtime },
        });
      } else {
        expect(request).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            method: 'POST',
            path: service + ':setIamPolicy',
            body: expect.objectContaining({
              policy: {
                bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }],
                etag: '',
                version: 3,
              },
            }),
          })
        );
        expect(poll.mock.invocationCallOrder.at(-1)).toBeLessThan(
          request.mock.invocationCallOrder[0]
        );
      }
      request.mockClear();
    }
    expect(create).toHaveBeenCalledTimes(12);
  } finally {
    request.mockRestore();
    poll.mockRestore();
    create.mockRestore();
  }
});
