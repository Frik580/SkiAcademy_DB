// @vitest-environment node
// CA-PERF-02: the one approved addition of two Functions to the Production fleet.
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../../scripts/productionIdentity.json';
import { planRelease } from '../../scripts/release/releasePlanner.mjs';
import { validatePlan } from '../../scripts/productionRelease.mjs';
import { parseArgs } from '../../scripts/productionDeploy.mjs';
import { analysisOf, candidateOf, releaseApproval, snapshotOf } from './productionDeployFixtures';

const require = createRequire(import.meta.url);
const { makePolicy, nameOf } = require('../../scripts/productionFunctions.cjs');
const { serviceOf } = require('../../scripts/productionInitial.cjs');
const transitions = require('../../scripts/productionTransition.cjs');
const { project, region, runtime } = manifest;
const SCHEDULED = 'scheduledReconcilePublicHome';
const RATING = 'syncPublicHomeInstructorRating';
const created = [SCHEDULED, RATING];
const PHRASE = 'CREATE 2 FUNCTIONS ca-perf-02';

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

describe('fleet transition in the Functions child', () => {
  const { Client } = require('firebase-tools/lib/apiv2');
  const run = require('firebase-tools/lib/gcp/run');
  const scheduler = require('firebase-tools/lib/gcp/cloudscheduler');
  const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
  const build = require('firebase-tools/lib/deploy/functions/build');
  const prompts = require('firebase-tools/lib/deploy/functions/prompts');
  const artifacts = require('firebase-tools/lib/functions/artifacts');
  const patched: [any, string][] = [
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
});
