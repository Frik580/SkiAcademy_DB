// @vitest-environment node
// CA-PERF-02: the one approved addition of two Functions to the Production fleet.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../../scripts/productionIdentity.json';
import { planRelease } from '../../scripts/release/releasePlanner.mjs';
import { validatePlan } from '../../scripts/productionRelease.mjs';
import { parseArgs } from '../../scripts/productionDeploy.mjs';
import {
  CA_PERF_02,
  CHAT_STREAM_MEMORY,
  NEW,
  OLD,
  REPOSITORY_RESIZE,
  REPOSITORY_TRANSITION,
  analysisOf,
  candidateOf,
  pinResize,
  pinTransition,
  releaseApproval,
  snapshotOf,
} from './productionDeployFixtures';

const require = createRequire(import.meta.url);
const {
  makePolicy,
  nameOf,
  normalizeTransitionJob,
} = require('../../scripts/productionFunctions.cjs');
const { serviceOf } = require('../../scripts/productionInitial.cjs');
const transitions = require('../../scripts/productionTransition.cjs');
const {
  BATCH_SIZE,
  BATCH_PAUSE_MS,
  createBatches,
} = require('../../scripts/productionBatches.cjs');
const { project, region, runtime } = manifest;
const SCHEDULED = 'scheduledReconcilePublicHome';
const RATING = 'syncPublicHomeInstructorRating';
const created = [SCHEDULED, RATING];
const PHRASE = 'CREATE 2 FUNCTIONS ca-perf-02';
beforeEach(() => pinTransition(CA_PERF_02));
afterEach(() => pinTransition(REPOSITORY_TRANSITION));

function before(present: string[] = []) {
  const snapshot = snapshotOf();
  for (const id of created) if (!present.includes(id)) delete snapshot.functions[id];
  return snapshot;
}
const plan = (options: any, snapshot = before(), analysis: any = analysisOf()) =>
  planRelease({ snapshot, candidate: candidateOf(), analysis, options });
const transitionPlan = (snapshot = before()) =>
  plan(
    { scope: 'functions', transition: 'ca-perf-02' },
    snapshot,
    analysisOf({ changed: ['syncClientCourseSignal', 'optimizeImage'] })
  );
const approved = () => {
  const snapshot = before();
  return releaseApproval(transitionPlan(snapshot), snapshot);
};
const codes = (p: any) => p.blocked.map((b: any) => b.code);

describe('no pending transition', () => {
  beforeEach(() => pinTransition(REPOSITORY_TRANSITION));

  it('pins none after ca-perf-02 and keeps both Functions in the fleet', () => {
    expect(REPOSITORY_TRANSITION).toBeNull();
    expect(Object.keys(manifest.functions)).toHaveLength(67);
    expect(Object.keys(manifest.functions)).toEqual(expect.arrayContaining(created));
  });

  it('refuses the completed transition and every other CREATE', () => {
    for (const snapshot of [before(), before(created)])
      expect(codes(transitionPlan(snapshot))).toContain('UNKNOWN_TRANSITION');
    for (const scope of ['auto', 'full', 'functions']) {
      const p = plan({ scope });
      expect(p.status).toBe('BLOCKED');
      expect(codes(p)).toContain('GUARD_CREATE_INVOKER');
      expect(JSON.stringify(p.blocked)).not.toContain('--transition');
    }
    expect(plan({ scope: 'functions' }, before(created)).status).toBe('NO_CHANGES');
  });

  it('rejects an old approval and tolerates no missing Function', () => {
    pinTransition(CA_PERF_02);
    const a = approved();
    pinTransition(REPOSITORY_TRANSITION);
    expect(() => validatePlan(a)).toThrow('unapproved transition');
    expect(() => makePolicy(a)).toThrow('unapproved transition');
    expect(transitions.missingCreates([], assertOk)).toEqual([]);
  });
});

describe('fleet transition plan', () => {
  it('pins exactly the two private Functions', () => {
    expect(transitions.pending.creates).toEqual(created);
    expect(Object.isFrozen(transitions.pending.creates)).toBe(true);
    for (const id of created as (keyof typeof manifest.functions)[])
      expect(['scheduler', 'eventarc']).toContain(manifest.functions[id].type);
  });

  it('stops an ordinary Functions release and names the transition command', () => {
    for (const scope of ['auto', 'full', 'functions']) {
      const p = plan({ scope });
      expect(p.status).toBe('BLOCKED');
      expect(p.blocked).toHaveLength(2);
      expect(p.blocked[0].detail).toContain('--transition ca-perf-02');
    }
  });

  it('keeps Hosting and Rules plannable before the transition', () => {
    const changed = analysisOf({ paths: ['src/App.tsx'] });
    expect(plan({ scope: 'hosting' }, before(), changed)).toMatchObject({
      status: 'READY',
      phases: ['hosting'],
    });
    const snapshot = before();
    snapshot.rules.firestore.hash = 'old';
    expect(plan({ scope: 'rules' }, snapshot)).toMatchObject({
      status: 'READY',
      phases: ['firestore'],
    });
  });

  it('creates only the two and defers every changed Function', () => {
    const p = transitionPlan();
    expect(p.status).toBe('READY');
    expect(p.phases).toEqual(['functions']);
    expect([...p.components.functions.targets].sort()).toEqual(created);
    expect([...p.deferred].sort()).toEqual(['optimizeImage', 'syncClientCourseSignal']);
    expect(p.confirmations).toEqual(['DEPLOY', PHRASE]);
  });

  it('refuses an unknown, widened, repeated or half-done transition', () => {
    expect(codes(plan({ scope: 'functions', transition: 'other' }))).toContain(
      'UNKNOWN_TRANSITION'
    );
    expect(codes(plan({ scope: 'auto', transition: 'ca-perf-02' }))).toContain('TRANSITION_SCOPE');
    expect(
      codes(plan({ scope: 'functions', transition: 'ca-perf-02', functions: ['optimizeImage'] }))
    ).toContain('TRANSITION_SCOPE');
    expect(codes(transitionPlan(before([RATING])))).toContain('TRANSITION_STATE');
    expect(codes(transitionPlan(before(created)))).toContain('TRANSITION_STATE');
  });

  it('never lets the transition carry another new Function', () => {
    const snapshot = before();
    delete snapshot.functions.optimizeImage;
    const p = transitionPlan(snapshot);
    expect(p.status).toBe('BLOCKED');
    expect(p.blocked.map((b: any) => b.detail).join()).toContain('optimizeImage');
  });

  it('is a separate command that cannot join a general release', () => {
    expect(parseArgs(['functions', '--transition', 'ca-perf-02']).transition).toBe('ca-perf-02');
    for (const command of ['release', 'full', 'hosting', 'rules', 'complete', 'rollback'])
      expect(() => parseArgs([command, '--transition', 'ca-perf-02'])).toThrow('only valid');
  });
});

describe('fleet transition approval', () => {
  it('accepts exactly what the planner produced', () => {
    const a = approved();
    expect(() => validatePlan(a)).not.toThrow();
    expect(Object.keys(a.transition.invokers)).toEqual(created);
    for (const delta of Object.values(a.transition.invokers) as any[])
      expect(delta).toMatchObject({
        role: 'roles/run.invoker',
        member: 'serviceAccount:' + runtime,
      });
  });

  const tampered: [string, (a: any) => void][] = [
    ['public invoker', (a) => (a.transition.invokers[RATING].member = 'allUsers')],
    ['other role', (a) => (a.transition.invokers[RATING].role = 'roles/run.admin')],
    ['other service', (a) => (a.transition.invokers[RATING].service = serviceOf('optimizeImage'))],
    ['third Function', (a) => a.transition.creates.push('optimizeImage')],
    ['another id', (a) => (a.transition.id = 'next')],
    [
      'another Scheduler job moved',
      (a) => a.transition.schedulerTargets.push('scheduledExpireGuestLessonReservations'),
    ],
    ['no Scheduler job named', (a) => (a.transition.schedulerTargets = [])],
    ['PATCH beside CREATE', (a) => (a.operations.optimizeImage = 'PATCH')],
    ['third CREATE', (a) => (a.operations.optimizeImage = 'CREATE')],
    ['one CREATE only', (a) => (a.operations[RATING] = 'SKIP')],
    ['Rules in the same release', (a) => a.phases.push('firestore')],
    ['missing typed phrase', (a) => (a.confirmation.phrases = ['DEPLOY', 'CREATE'])],
    ['legacy scope', (a) => (a.scope = 'functions')],
    ['initial mode', (a) => (a.mode = 'initial')],
  ];
  it.each(tampered)('rejects %s', (_name, change) => {
    const a = approved();
    change(a);
    expect(() => validatePlan(a)).toThrow();
    expect(() => transitions.validateTransition(a, assertOk)).toThrow('unapproved transition');
    expect(() => makePolicy(a)).toThrow('unapproved transition');
  });

  it('moves the target of exactly one new Scheduler job', () => {
    expect(transitions.pending.schedulerTargets).toEqual([SCHEDULED]);
    expect(approved().transition.schedulerTargets).toEqual([SCHEDULED]);
    const widened = { ...transitions.pending, schedulerTargets: [SCHEDULED, RATING] };
    const a = approved();
    a.transition = transitions.approvalOf(widened);
    expect(() => transitions.validateTransition(a, assertOk, widened)).toThrow(
      'unapproved transition'
    );
  });

  it('needs publication explicitly switched off before the Functions exist', async () => {
    const get = vi.fn(async () => ({ fields: { enabled: { booleanValue: false } } }) as any);
    await expect(transitions.requirePublicationOff(get, assertOk)).resolves.toContain('false');
    expect(get.mock.calls[0]).toEqual([
      'firestore',
      `v1/projects/${project}/databases/(default)/documents/public_read_model_state/home?mask.fieldPaths=enabled`,
    ]);
    for (const doc of [{}, undefined, { fields: { enabled: { booleanValue: true } } }])
      await expect(transitions.requirePublicationOff(async () => doc, assertOk)).rejects.toThrow(
        'publication is not switched off'
      );
  });
});

function assertOk(ok: unknown, message: string) {
  if (!ok) throw new Error(message);
}

describe('Functions batches', () => {
  it('stay below 60 Cloud Run writes per minute even with two writes per Function', () => {
    expect(BATCH_SIZE * 2).toBeLessThan(60);
    expect(BATCH_PAUSE_MS).toBeGreaterThanOrEqual(60000);
  });

  it('do not delay a small release and continue after a failed Function', async () => {
    const pause = vi.fn(async () => undefined);
    const small = createBatches({ total: 3, size: 3, pause });
    await Promise.all([1, 2, 3].map((n) => small(async () => n)));
    expect(pause).not.toHaveBeenCalled();
    const run = createBatches({ total: 5, size: 2, pause });
    const results = await Promise.allSettled(
      [0, 1, 2, 3, 4].map((n) =>
        run(async () => {
          if (n === 1) throw new Error('quota');
          return n;
        })
      )
    );
    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    expect(pause).toHaveBeenCalledTimes(2);
  });
});

describe('fleet transition in the Functions child', () => {
  const { Client } = require('firebase-tools/lib/apiv2');
  const run = require('firebase-tools/lib/gcp/run');
  const scheduler = require('firebase-tools/lib/gcp/cloudscheduler');
  const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
  const build = require('firebase-tools/lib/deploy/functions/build');
  const prompts = require('firebase-tools/lib/deploy/functions/prompts');
  const artifacts = require('firebase-tools/lib/functions/artifacts');
  const { Fabricator } = require('firebase-tools/lib/deploy/functions/release/fabricator');
  const patched: [any, string][] = [
    [Fabricator.prototype, 'createEndpoint'],
    [Fabricator.prototype, 'updateEndpoint'],
    [Client.prototype, 'request'],
    [run, 'setInvokerCreate'],
    [run, 'setInvokerUpdate'],
    [scheduler, 'createOrReplaceJob'],
    [scheduler, 'deleteJob'],
    [gcf, 'generateUploadUrl'],
    [build, 'resolveBackend'],
    [prompts, 'promptForFailurePolicies'],
    [artifacts, 'checkCleanupPolicy'],
  ];
  let originals: any[];
  let wires: any[];
  let policies: Map<string, any>;
  let conflict = false;

  beforeEach(() => {
    originals = patched.map(([target, key]) => target[key]);
    wires = [];
    policies = new Map();
    conflict = false;
    Client.prototype.request = async (wire: any) => {
      wires.push(wire);
      const name = wire.path.slice(1).split(':')[0];
      if (wire.method === 'GET' && name.includes('/jobs/')) return { status: 404, body: {} };
      if (wire.path.endsWith(':getIamPolicy'))
        return { body: policies.get(name) ?? { etag: 'read' } };
      if (wire.path.endsWith(':setIamPolicy')) {
        if (conflict) throw Object.assign(new Error('etag conflict'), { status: 409 });
        policies.set(name, { ...wire.body.policy, etag: 'written' });
        return { body: policies.get(name) };
      }
      return { body: { name } };
    };
    gcf.generateUploadUrl = async () => ({
      storageSource: source,
      uploadUrl: 'https://storage.googleapis.com/upload',
    });
    prompts.promptForFailurePolicies = vi.fn();
  });
  afterEach(() => patched.forEach(([target, key], i) => (target[key] = originals[i])));

  const source = { object: 'release.zip', bucket: `gcf-v2-sources-${manifest.number}-${region}` };
  const createPayload = (id: 'scheduledReconcilePublicHome' | 'syncPublicHomeInstructorRating') => {
    const spec: any = manifest.functions[id];
    return {
      name: nameOf(id),
      eventTrigger: spec.document
        ? {
            eventType: spec.eventType,
            triggerRegion: manifest.eventRegion,
            serviceAccountEmail: runtime,
            retryPolicy: 'RETRY_POLICY_RETRY',
            eventFilters: [
              { attribute: 'namespace', value: '(default)' },
              { attribute: 'database', value: '(default)' },
              { attribute: 'document', operator: 'match-path-pattern', value: spec.document },
            ],
          }
        : undefined,
      labels: {
        commit_sha: 'b'.repeat(40),
        commit_dirty: 'false',
        'deployment-scheduled': String(spec.type === 'scheduler'),
      },
      serviceConfig: {
        ...(manifest.profiles as any)[spec.profile],
        serviceAccountEmail: runtime,
        secretEnvironmentVariables: spec.secret ? [manifest.secret] : [],
      },
      buildConfig: {
        entryPoint: id,
        runtime: manifest.node,
        source: { storageSource: source },
      },
    };
  };
  const writes = () => wires.filter((wire) => wire.path.endsWith(':setIamPolicy'));
  const install = async () => {
    const policy = makePolicy(approved());
    policy.install();
    await gcf.generateUploadUrl(project, region);
    return policy;
  };

  it('makes Firebase CLI release the fleet in batches', async () => {
    const targets = Object.keys(manifest.functions).filter((id) => !created.includes(id));
    const started: string[] = [];
    const running: { id: string; end: () => void }[] = [];
    Fabricator.prototype.updateEndpoint = ({ endpoint }: any) => {
      started.push(endpoint.id);
      return new Promise<void>((end) => running.push({ id: endpoint.id, end }));
    };
    const pauses: { ms: number; end: () => void }[] = [];
    const approval = {
      operations: Object.fromEntries(targets.map((id) => [id, 'PATCH'])),
      baseline: { functions: {} },
      sha: 'b'.repeat(40),
      scope: 'release',
    };
    for (const id of created) (approval.operations as any)[id] = 'SKIP';
    makePolicy(approval, undefined, undefined, {
      pause: (ms: number) => new Promise<void>((end) => pauses.push({ ms, end })),
    }).install();
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const all = targets.map((id) =>
      Fabricator.prototype.updateEndpoint.call({}, { endpoint: { id } })
    );
    await settle();
    expect(started).toEqual(targets.slice(0, BATCH_SIZE));
    for (const { end } of running.splice(1)) end();
    await settle();
    expect(pauses).toEqual([]); // one Function of the batch is still running
    running.pop()!.end();
    await settle();
    expect(pauses.map((p) => p.ms)).toEqual([BATCH_PAUSE_MS]);
    expect(started).toHaveLength(BATCH_SIZE);
    for (let done = BATCH_SIZE; done < targets.length; done += BATCH_SIZE) {
      pauses.pop()!.end();
      await settle();
      expect(started).toEqual(targets.slice(0, done + BATCH_SIZE));
      for (const { end } of running.splice(0)) end();
      await settle();
    }
    await Promise.all(all);
    expect(started).toEqual(targets);
  });

  it('grants the runtime alone the right to call each new service, once', async () => {
    const policy = await install();
    policy.payload(createPayload(RATING), 'create');
    policy.payload(createPayload(SCHEDULED), 'create');
    await run.setInvokerCreate(project, serviceOf(SCHEDULED), [runtime]);
    expect(writes()).toEqual([]);
    await policy.afterVerify();
    expect(writes().map((wire) => [wire.path, wire.body.policy.bindings])).toEqual(
      created.map((id) => [
        '/' + serviceOf(id) + ':setIamPolicy',
        [{ role: 'roles/run.invoker', members: ['serviceAccount:' + runtime] }],
      ])
    );
  });

  it('refuses a public or foreign invoker and any other IAM write', async () => {
    const policy = await install();
    policy.payload(createPayload(SCHEDULED), 'create');
    await expect(run.setInvokerCreate(project, serviceOf(SCHEDULED), ['public'])).rejects.toThrow(
      'unapproved CLI invoker'
    );
    await expect(
      run.setInvokerCreate(project, serviceOf('optimizeImage'), [runtime])
    ).rejects.toThrow('unapproved CLI invoker');
    const client = new Client({ urlPrefix: 'https://run.googleapis.com', apiVersion: 'v2' });
    expect(() =>
      client.request({ method: 'POST', path: '/' + serviceOf(SCHEDULED) + ':setIamPolicy' })
    ).toThrow('unapproved infrastructure write');
    await expect(policy.afterVerify()).rejects.toThrow('incomplete managed CLI operations');
    expect(writes()).toEqual([]);
  });

  it('stops without a retry when the service policy changed or is already public', async () => {
    const start = async () => {
      const policy = await install();
      policy.payload(createPayload(RATING), 'create');
      policy.payload(createPayload(SCHEDULED), 'create');
      await run.setInvokerCreate(project, serviceOf(SCHEDULED), [runtime]);
      return policy;
    };
    const policy = await start();
    conflict = true;
    await expect(policy.afterVerify()).rejects.toThrow('etag conflict');
    expect(writes()).toHaveLength(1);
    conflict = false;
    policies.set(serviceOf(SCHEDULED), {
      etag: 'x',
      bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }],
    });
    await expect(policy.afterVerify()).rejects.toThrow('unexpected public IAM binding');
    expect(writes()).toHaveLength(1);
  });

  it('acknowledges only the retry policy of the new trigger', async () => {
    const prompt = prompts.promptForFailurePolicies;
    await install();
    const backendOf = (...names: string[]) => ({
      endpoints: {
        [region]: Object.fromEntries(
          names.map((id) => [id, { id, project, region, eventTrigger: { retry: true } }])
        ),
      },
      environmentVariables: {},
      requiredAPIs: [],
    });
    const have = backendOf('syncClientUserSignal');
    prompts.promptForFailurePolicies({}, backendOf(RATING, 'syncClientUserSignal'), have);
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0][0]).toEqual({ force: true });
    expect(() =>
      prompts.promptForFailurePolicies({}, backendOf(RATING, 'syncClientCourseSignal'), have)
    ).toThrow('unexpected retry policy');
  });
  // CA-PERF-02 Production, 22.12.2026: firebase-tools builds the new job from the Function it has
  // just created (fabricator: endpoint.uri = resultFunction.url), so its target is the
  // cloudfunctions.net URL with no audience. The guard stopped it as Scheduler drift.
  const cliUri = (id: string) => `https://${region}-${project}.cloudfunctions.net/${id}`;
  const cliJobOf = (id: string, change: (endpoint: any) => void = () => {}) => {
    const spec: any = manifest.functions[id as keyof typeof manifest.functions];
    const endpoint: any = {
      id,
      project,
      region,
      platform: 'gcfv2',
      entryPoint: id,
      runtime: manifest.node,
      uri: cliUri(id),
      serviceAccount: runtime,
      timeoutSeconds: 60,
      scheduleTrigger: { schedule: spec.schedule, timeZone: spec.timeZone, retryConfig: {} },
    };
    change(endpoint);
    return scheduler.jobFromEndpoint(endpoint, region, manifest.number);
  };
  const schedulerWrites = () =>
    wires.filter((wire) => wire.method !== 'GET' && wire.path.includes('/jobs'));
  const withScheduled = async () => {
    const policy = await install();
    policy.payload(createPayload(SCHEDULED), 'create');
    return policy;
  };

  it('creates the new job at the manifest URL from the request the Firebase CLI sends', async () => {
    const job = await cliJobOf(SCHEDULED);
    expect(job.httpTarget).toEqual({
      uri: cliUri(SCHEDULED),
      httpMethod: 'POST',
      oidcToken: { serviceAccountEmail: runtime },
    });
    await withScheduled();
    await scheduler.createOrReplaceJob(job);
    const uri = manifest.functions[SCHEDULED].uri;
    expect(schedulerWrites().map((wire) => [wire.method, wire.path, wire.body])).toEqual([
      [
        'POST',
        `/projects/${project}/locations/${region}/jobs`,
        {
          ...job,
          httpTarget: {
            uri,
            httpMethod: 'POST',
            oidcToken: { serviceAccountEmail: runtime, audience: uri },
          },
        },
      ],
    ]);
  });

  const refused: [string, (endpoint: any) => void, string][] = [
    [
      'a foreign address',
      (e) => (e.uri = 'https://example.com/scheduledReconcilePublicHome'),
      'target',
    ],
    ['another Function URL', (e) => (e.uri = cliUri('optimizeImage')), 'target'],
    [
      'another project',
      (e) => (e.uri = cliUri(SCHEDULED).replace(project, 'ski-school-staging')),
      'target',
    ],
    ['another schedule', (e) => (e.scheduleTrigger.schedule = 'every 1 minutes'), 'drift'],
    [
      'another identity',
      (e) => (e.serviceAccount = 'other@example.iam.gserviceaccount.com'),
      'drift',
    ],
    ['a retry policy', (e) => (e.scheduleTrigger.retryConfig = { retryCount: 3 }), 'drift'],
  ];
  it.each(refused)('refuses a new job with %s and writes nothing', async (_name, change, error) => {
    const job = await cliJobOf(SCHEDULED, change);
    await withScheduled();
    expect(() => scheduler.createOrReplaceJob(job)).toThrow(
      error === 'target' ? 'unexpected Scheduler target' : 'Scheduler drift'
    );
    expect(schedulerWrites()).toEqual([]);
  });

  it('refuses a foreign audience and any other Scheduler job', async () => {
    await withScheduled();
    const job = await cliJobOf(SCHEDULED);
    job.httpTarget.oidcToken.audience = 'https://example.com/';
    expect(() => scheduler.createOrReplaceJob(job)).toThrow('unexpected Scheduler target');
    const other = await cliJobOf('scheduledExpireGuestLessonReservations');
    expect(() => scheduler.createOrReplaceJob(other)).toThrow('unapproved Scheduler change');
    expect(schedulerWrites()).toEqual([]);
  });

  it('moves nothing outside the transition CREATE', async () => {
    const job = await cliJobOf(SCHEDULED);
    const transition = approved().transition;
    const ops = { [SCHEDULED]: 'CREATE' };
    expect(normalizeTransitionJob(job, SCHEDULED, undefined, ops)).toBe(job);
    expect(normalizeTransitionJob(job, SCHEDULED, transition, { [SCHEDULED]: 'PATCH' })).toBe(job);
    const other = await cliJobOf('scheduledExpireGuestLessonReservations');
    const otherOps = { scheduledExpireGuestLessonReservations: 'CREATE' };
    expect(
      normalizeTransitionJob(other, 'scheduledExpireGuestLessonReservations', transition, otherOps)
    ).toBe(other);
    expect(() =>
      normalizeTransitionJob(job, SCHEDULED, { ...transition, creates: [RATING] }, ops)
    ).toThrow('unexpected Scheduler target');
    const renamed = { ...job, name: job.name.replace(region, 'europe-west1') };
    expect(() => normalizeTransitionJob(renamed, SCHEDULED, transition, ops)).toThrow(
      'unexpected Scheduler target'
    );
  });
});

describe('pinned runtime option', () => {
  const STREAM = 'chatMessagesStream';
  const { checkConfig } = require('../../scripts/productionFunctions.cjs');
  beforeEach(() => {
    pinTransition(null);
    pinResize(CHAT_STREAM_MEMORY);
  });
  afterEach(() => pinResize(REPOSITORY_RESIZE));

  // The manifest Production runs at OLD: the stream still has 256 MiB there.
  const older = (change: (profiles: any[]) => void = () => {}) => {
    const old: any = structuredClone(manifest);
    old.profiles[old.functions[STREAM].profile].availableMemory = '256Mi';
    change(old.profiles);
    return old;
  };
  const resize = ({ old = older(), snapshot = snapshotOf(), options = {} as any } = {}) =>
    planRelease({
      snapshot,
      candidate: candidateOf(),
      analysis: {
        ...analysisOf({ changed: [STREAM] }),
        manifestAt: (sha: string) => (sha === OLD ? old : structuredClone(manifest)),
      } as any,
      options: { scope: 'functions', ...options },
    });
  const live = (id: string, change = {}): any => {
    const spec = (manifest.functions as any)[id];
    return {
      name: nameOf(id),
      labels: { commit_sha: OLD, commit_dirty: 'false' },
      buildConfig: { entryPoint: id, runtime: manifest.node, source: { storageSource: {} } },
      serviceConfig: {
        ...(manifest.profiles as any)[spec.profile],
        serviceAccountEmail: runtime,
        secretEnvironmentVariables: spec.secret ? [manifest.secret] : [],
        ...change,
      },
    };
  };
  const old = { availableMemory: '256Mi' };

  it('leaves nothing pinned in the repository, and the manifest keeps the new value', () => {
    // Released on 29.12.2026. The next pin needs its own reviewed change, this test included.
    expect(REPOSITORY_RESIZE).toBeNull();
    const { functions, profiles } = manifest as any;
    expect(profiles[functions[STREAM].profile].availableMemory).toBe('512Mi');
    expect(
      Object.keys(functions).filter((id) => functions[id].profile === functions[STREAM].profile)
    ).toEqual([STREAM]);
  });

  it('plans the pinned change as an ordinary update and names it', () => {
    const p = resize();
    expect(p).toMatchObject({ status: 'READY', risk: 'ELEVATED', phases: ['functions'] });
    expect(p.components.functions.targets).toEqual([STREAM]);
    expect(p.riskReasons.map((r: any) => r.detail)).toContain(
      STREAM + ' availableMemory 256Mi -> 512Mi'
    );
  });

  it('blocks the same change without a pin and any other profile change with it', () => {
    const of = (id: string, change: object) =>
      older((profiles) => Object.assign(profiles[(manifest.functions as any)[id].profile], change));
    for (const wrong of [
      of(STREAM, { availableMemory: '128Mi' }),
      of(STREAM, { maxInstanceCount: 5 }),
      of('optimizeImage', { availableMemory: '256Mi' }),
    ])
      expect(codes(resize({ old: wrong }))).toContain('GUARD_PROFILE_CHANGE');
    pinResize(null);
    expect(codes(resize())).toContain('GUARD_PROFILE_CHANGE');
  });

  it('treats the old memory as drift with the pins of the repository', () => {
    // CA-PERF-05: someone returns the released stream to 256 MiB by hand. No state of the release
    // may accept it, neither a Function it skips nor one it has not written yet.
    pinResize(REPOSITORY_RESIZE);
    for (const options of [{}, { live: true }, { live: true, unwritten: true }]) {
      expect(() => checkConfig(live(STREAM, old), STREAM, OLD, options)).toThrow(
        STREAM + ' availableMemory'
      );
      expect(() => checkConfig(live(STREAM), STREAM, OLD, options)).not.toThrow();
    }
    expect(codes(resize())).toContain('GUARD_PROFILE_CHANGE');
    // Production after the release: the live commit has the same profile, so nothing is held back.
    expect(resize({ old: structuredClone(manifest) })).toMatchObject({
      status: 'READY',
      blocked: [],
      components: { functions: { targets: [STREAM] } },
    });
  });

  it('does not hold the other Functions back once the stream runs the new commit', () => {
    pinResize(null);
    const snapshot = snapshotOf({ shas: { [STREAM]: NEW } });
    expect(resize({ snapshot })).toMatchObject({ status: 'NO_CHANGES', blocked: [] });
  });

  it('accepts the old value only on the pinned Function and only before its write', () => {
    const unwritten = { live: true, unwritten: true };
    expect(() => checkConfig(live(STREAM, old), STREAM, OLD, unwritten)).not.toThrow();
    expect(() => checkConfig(live(STREAM), STREAM, OLD, unwritten)).not.toThrow();
    for (const [id, change, options] of [
      [STREAM, old, { live: true }],
      [STREAM, old, {}],
      [STREAM, { availableMemory: '1Gi' }, unwritten],
      [STREAM, { ...old, maxInstanceRequestConcurrency: 80 }, unwritten],
      ['optimizeImage', old, unwritten],
    ] as const)
      expect(() => checkConfig(live(id, change), id, OLD, options)).toThrow('guard: ' + id);
    pinResize(null);
    expect(() => checkConfig(live(STREAM, old), STREAM, OLD, unwritten)).toThrow('availableMemory');
  });

  it('sends and verifies only the new value once the release writes the Function', async () => {
    const snapshot = snapshotOf();
    const approval = releaseApproval(resize({ snapshot }), snapshot);
    const written = (change = {}) => {
      const fn = live(STREAM, { revision: 'chatmessagesstream-00002-abc', ...change });
      fn.labels.commit_sha = NEW;
      return fn;
    };
    const run = { latestReadyRevision: 'other' };
    const policy = makePolicy(approval, async () => ({}));
    expect(() => policy.payload(written(old), 'update')).toThrow(STREAM + ' availableMemory');
    expect(() => policy.payload(written(), 'update')).toThrow('source does not match upload');
    await expect(policy.revision(written(old), run, {})).rejects.toThrow(
      STREAM + ' availableMemory'
    );
    await expect(policy.revision(written(), run, {})).rejects.toThrow('unexpected revision');
  });
});
