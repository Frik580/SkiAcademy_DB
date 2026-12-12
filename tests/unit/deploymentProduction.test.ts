// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runReleaseCommand } from '../../scripts/runReleaseCommand.mjs';
import { renderFunctionsProvenanceModule } from '../../scripts/deploymentProvenance.mjs';
import {
  validatePlan,
  readApproval,
  verifyCompiledProvenance,
} from '../../scripts/productionRelease.mjs';
import manifest from '../../scripts/productionIdentity.json';
import pkg from '../../package.json';
import config from '../../firebase.json';
import graph from '../../docs/operations/ca-sec-07h-graph.json';
import stage from '../../docs/operations/ca-sec-07h-stage.json';
import prod from '../../docs/operations/ca-sec-07h-prod.json';

const require = createRequire(import.meta.url);
const {
  makePolicy,
  checkConfig,
  checkJob,
  nameOf,
} = require('../../scripts/productionFunctions.cjs');
const { createGuard, checkPredeploy } = require('../../scripts/stagingFunctionsDeploy.cjs');
// Keep cold SDK loading out of individual test deadlines, regardless of test order.
const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
const { Fabricator } = require('firebase-tools/lib/deploy/functions/release/fabricator');
const { project, number, functions, region, runtime, builder } = manifest;
const ids = Object.keys(functions) as (keyof typeof functions)[];
const sha = 'b'.repeat(40);
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const proof = { status: 'PASS', digest: 'c'.repeat(64) };
const phasesByScope = {
  full: ['functions', 'firestore', 'storage', 'hosting'],
  functions: ['functions'],
  hosting: ['hosting'],
  rules: ['firestore'],
};
type Scope = keyof typeof phasesByScope;
function fixture(scope: Scope = 'full') {
  const phases = [...phasesByScope[scope]];
  const has = phases.includes('functions');
  const operations = Object.fromEntries(has ? ids.map((id) => [id, 'PATCH']) : []);
  const baseline = {
    functions: Object.fromEntries(
      has ? ids.map((id) => [id, { revision: id.toLowerCase() + '-00001-abc', sha }]) : []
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
    managed: Object.fromEntries(
      has
        ? ids
            .filter((id) => functions[id].type !== 'http')
            .map((id) => [id, functions[id].type + ':PATCH'])
        : []
    ),
  };
  const local = {
    rc: JSON.parse(readFileSync('.firebaserc', 'utf8')),
    config: structuredClone(config),
    gitHead: sha,
    gitStatus: '',
    origin: 'https://github.com/Frik580/SkiAcademy_DB.git',
    vite: {
      VITE_FIREBASE_PROJECT_ID: project,
      VITE_FIREBASE_MESSAGING_SENDER_ID: number,
      VITE_FIREBASE_APP_ID: '1:' + number + ':web:test',
      VITE_FIREBASE_STORAGE_BUCKET: project + '.firebasestorage.app',
    },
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
  const command = {
    full: 'deploy:prod:full',
    functions: 'deploy:functions:prod',
    hosting: 'deploy:prod',
    rules: 'deploy:rules:prod',
  } as const;
  const script = pkg.scripts[command[scope]];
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

describe('production manifest and pinned Firebase boundaries', () => {
  it('matches the audited 67, 55+12 and disjoint proposed waves', () => {
    expect(ids).toEqual(Object.keys(stage));
    expect(ids).toEqual(Object.keys(graph.exports));
    expect(ids.filter((id) => Object.hasOwn(prod, id))).toHaveLength(55);
    expect(
      [1, 2, 3, 4, 5].map((w) => ids.filter((id) => graph.exports[id].wave === w).length)
    ).toEqual([1, 14, 7, 37, 8]);
    expect(graph.exports.queryLessonPricingSettingsReadModel.wave).toBe(1);
    expect(ids.filter((id) => functions[id].secret)).toHaveLength(42);
    expect(JSON.stringify(manifest)).not.toContain('ski-school-staging');
    for (const id of ids) {
      const { serviceAccountEmail, revision, secretEnvironmentVariables, ...opts } = stage[id]
        .options as typeof stage.executeCanonicalCommand.options;
      expect(manifest.profiles[functions[id].profile]).toEqual(opts);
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
    run.trafficStatuses[0].percent = 50;
    await expect(verify()).rejects.toThrow();
    run.trafficStatuses[0].percent = 100;
    build.serviceAccount = '';
    await expect(verify()).rejects.toThrow();
    build.serviceAccount = builder;
    live.containers[0].image = 'wrong';
    await expect(verify()).rejects.toThrow();
  });
});

describe('metadata gates with mocked read-only APIs', () => {
  const exercise = async (fault: string, scope: Scope = 'full') => {
    const f = fixture(scope);
    const a = f.approval;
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
            jobs: ids.flatMap((id) => {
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
                  attemptDeadline: '180s',
                  httpTarget: {
                    uri: x.uri,
                    httpMethod: 'POST',
                    oidcToken: { serviceAccountEmail: runtime },
                  },
                },
              ];
            }),
          };
        case 'eventarc':
          return {
            triggers: ids.flatMap((id) => {
              const x = functions[id];
              if (!('document' in x)) return [];
              return [
                {
                  name: 'projects/' + project + '/locations/eur3/triggers/' + id,
                  serviceAccount: runtime,
                  destination: { cloudFunction: nameOf(id) },
                  transport: { pubsub: { topic: 'projects/' + project + '/topics/t' } },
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
            functions: ids
              .filter((id) => a.operations[id] !== 'CREATE')
              .map((id) => {
                const x = functions[id];
                return {
                  name: nameOf(id),
                  state: 'ACTIVE',
                  environment: 'GEN_2',
                  buildConfig: {
                    entryPoint: id,
                    runtime: 'nodejs22',
                    serviceAccount:
                      fault === 'compute' ? prod.bookingChatMedia.serviceAccount : builder,
                  },
                  labels: {
                    commit_sha: sha,
                    commit_dirty: 'false',
                    'deployment-scheduled': String(x.type === 'scheduler'),
                  },
                  serviceConfig: {
                    ...manifest.profiles[x.profile],
                    serviceAccountEmail: runtime,
                    revision: fault === 'revision' ? 'changed' : a.baseline.functions[id]?.revision,
                    secretEnvironmentVariables: x.secret ? [manifest.secret] : [],
                  },
                  eventTrigger:
                    'document' in x
                      ? {
                          eventType: x.eventType,
                          serviceAccountEmail: runtime,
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
        default:
          throw new Error('unmocked API');
      }
    });
    const result = await runReleaseCommand(f.script.split(' '), {
      ...f.options,
      production: { ...f.options.production, liveGate, reader: () => ({ get, principal: 'test' }) },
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
  it('accepts the complete baseline and stops at failed local build', async () => {
    const { result } = await exercise('');
    expect(result.report).toMatchObject({ status: 'BUILD_FAILED', completed: ['preflight'] });
  });
});

it('guards the pinned SDK upload, CREATE/PATCH payloads, and unapproved API writes without a network client', async () => {
  const scheduler = require('firebase-tools/lib/gcp/cloudscheduler');
  const build = require('firebase-tools/lib/deploy/functions/build');
  const { Client } = require('firebase-tools/lib/apiv2');
  const originals = {
    request: Client.prototype.request,
    resolve: build.resolveBackend,
    generate: gcf.generateUploadUrl,
    remove: scheduler.deleteJob,
    send: scheduler.createOrReplaceJob,
  };
  const source = {
    object: 'release.zip',
    bucket: 'gcf-v2-uploads-' + number + '.' + region + '.cloudfunctions.appspot.com',
  };
  const a = fixture().approval;
  const first = 'bookingChatMedia';
  const second = 'chatMessagesStream';
  a.operations[first] = 'CREATE';
  delete a.baseline.functions[first];
  const policy = makePolicy(a);
  const guard = createGuard(policy);
  const approved = new Map([
    [nameOf(first), 'create'],
    [nameOf(second), 'update'],
  ]);
  try {
    const request = vi.fn();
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
    for (const id of [first, second] as const) {
      const spec = functions[id];
      const fn = {
        name: nameOf(id),
        labels: { commit_sha: sha, commit_dirty: 'false' },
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
    expect(() => client.post('/target:setIamPolicy', {})).toThrow();
    expect(() => scheduler.deleteJob('job')).toThrow();
    expect(request).not.toHaveBeenCalled();
  } finally {
    Client.prototype.request = originals.request;
    gcf.generateUploadUrl = originals.generate;
    build.resolveBackend = originals.resolve;
    scheduler.deleteJob = originals.remove;
    scheduler.createOrReplaceJob = originals.send;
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
  expect(outcome.report.unchanged).toHaveLength(66);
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
    const targets = ids.filter((id) => graph.exports[id].action === 'CREATE');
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
