import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const guard = require('../../scripts/stagingFunctionsDeploy.cjs');
const project = 'ski-school-staging';
const parent = `projects/${project}/locations/us-central1`;
const runtime = `carve-functions-runtime@${project}.iam.gserviceaccount.com`;
const builder = `projects/${project}/serviceAccounts/carve-functions-build@${project}.iam.gserviceaccount.com`;
const name = `${parent}/functions/guardProbe`;
const buildRef = 'projects/1005648185457/locations/us-central1/builds/1234-abcd';
const runRef = `${parent}/services/guardprobe`;

const endpoint = {
  project,
  region: 'us-central1',
  codebase: 'default',
  platform: 'gcfv2',
  id: 'guardProbe',
  serviceAccount: runtime,
  runtime: 'nodejs22',
  entryPoint: 'guardProbe',
  httpsTrigger: {},
  source: {
    storageSource: {
      bucket: 'gcf-v2-uploads-1005648185457.us-central1.cloudfunctions.appspot.com',
      object: 'functions.zip',
      generation: '123',
    },
  },
};

const live = {
  name,
  environment: 'GEN_2',
  state: 'ACTIVE',
  buildConfig: { serviceAccount: builder, build: buildRef },
  serviceConfig: { serviceAccountEmail: runtime, service: runRef, revision: 'guardprobe-00001-abc' },
};

const inventory = (...functions: unknown[]) => ({ functions, unreachable: [] });
const plan = (changes = {}) => ({
  default: {
    regionalChangesets: {
      region: {
        endpointsToCreate: [],
        endpointsToUpdate: [],
        endpointsToDelete: [],
        endpointsToSkip: [],
        ...changes,
      },
    },
  },
});

describe('staging Firebase Functions deploy guard', () => {
  it('requires the guarded launcher only for a staging Functions predeploy hook', () => {
    expect(() => guard.checkPredeploy({ GCLOUD_PROJECT: project })).toThrow('guarded staging');
    expect(() => guard.checkPredeploy({})).toThrow('project ID');
    expect(() => guard.checkPredeploy({ GCLOUD_PROJECT: 'another-project' })).not.toThrow();
    expect(() => guard.checkPredeploy({
      GCLOUD_PROJECT: project,
      CARVE_STAGING_FUNCTIONS_GUARD: guard.CLI_VERSION,
    })).not.toThrow();
  });

  it.each([
    { launch: 'unguarded', marker: undefined },
    { launch: 'guarded', marker: guard.CLI_VERSION },
  ])('checks a $launch staging deploy through the real Firebase predeploy shell', async ({ marker }) => {
    const { lifecycleHooks } = require('firebase-tools/lib/deploy/lifecycleHooks');
    const { functions } = require('../../firebase.json');
    const projectDir = dirname(require.resolve('../../firebase.json'));
    const predeploy = lifecycleHooks('functions', 'predeploy');
    const options = {
      projectId: project,
      projectRoot: projectDir,
      only: 'functions',
      config: {
        get: () => [{ ...functions[0], predeploy: functions[0].predeploy.slice(0, 1) }],
        projectDir,
        path: (source: string) => resolve(projectDir, source),
      },
    };
    vi.stubEnv('CARVE_STAGING_FUNCTIONS_GUARD', marker);
    try {
      if (marker === undefined) {
        await expect(predeploy({}, options)).rejects.toThrow(
          /predeploy error: Command terminated with non-zero exit code/
        );
      } else {
        await expect(predeploy({}, options)).resolves.toBeUndefined();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  }, 20000);

  it('accepts only a single exact Function ID when narrowing the release', () => {
    expect(guard.functionsSelector([])).toBe('functions');
    expect(guard.functionsSelector(['--function', 'caSec07fDeployGuardCanary'])).toBe('functions:caSec07fDeployGuardCanary');
    for (const args of [['--project', 'another-project'], ['--function', 'one,two'], ['--function', 'default.one']]) {
      expect(() => guard.functionsSelector(args)).toThrow('single Function ID');
    }
  });

  it('approves safe creates, updates and skips with the exact staging runtime', () => {
    expect(guard.approvePlan(plan({ endpointsToCreate: [endpoint] }), inventory())).toEqual(new Map([[name, 'create']]));
    expect(() => guard.approvePlan(plan({ endpointsToCreate: [endpoint] }), inventory(), `${parent}/functions/another`)).toThrow('exceeds the selected Function');
    expect(guard.approvePlan(plan({ endpointsToUpdate: [{ endpoint }] }), inventory(live))).toEqual(new Map([[name, 'update']]));
    expect(guard.approvePlan(plan({ endpointsToSkip: [endpoint] }), inventory(live))).toEqual(new Map([[name, 'skip']]));
  });

  it('rejects recreation, deletion, ambiguous inventory and existing identity drift', () => {
    expect(() => guard.approvePlan(plan({ endpointsToUpdate: [{ endpoint, deleteAndRecreate: endpoint }] }), inventory(live))).toThrow('recreation');
    expect(() => guard.approvePlan(plan({ endpointsToDelete: [endpoint] }), inventory(live))).toThrow('deletion');
    expect(() => guard.approvePlan(plan({ endpointsToCreate: [endpoint] }), inventory(live))).toThrow('already exists');
    expect(() => guard.approvePlan(plan({ endpointsToCreate: [endpoint] }), { functions: [], unreachable: ['us-east1'] })).toThrow('incomplete');
    expect(() => guard.approvePlan(plan({ endpointsToUpdate: [{ endpoint }] }), inventory({ ...live, buildConfig: {} }))).toThrow('build account');
    expect(() => guard.approvePlan(plan({ endpointsToUpdate: [{ endpoint }] }), inventory({ ...live, serviceConfig: {} }))).toThrow('runtime account');
    expect(() => guard.approvePlan(plan({ endpointsToCreate: [{ ...endpoint, serviceAccount: null }] }), inventory())).toThrow('runtime');
    expect(() => guard.approvePlan(plan({ endpointsToCreate: [{ ...endpoint, project: 'other-project' }] }), inventory())).toThrow('staging Gen 2');
  });

  it('guards actual Firebase CREATE and PATCH payloads at the pinned CLI write boundary', async () => {
    expect(require('firebase-tools/package.json').version).toBe(guard.CLI_VERSION);
    const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
    const { Client } = require('firebase-tools/lib/apiv2');
    const post = vi.spyOn(Client.prototype, 'post').mockResolvedValue({ body: {} });
    const patch = vi.spyOn(Client.prototype, 'patch').mockResolvedValue({ body: {} });
    const request = vi.spyOn(Client.prototype, 'request').mockRejectedValue(new Error('Network disabled'));
    try {
      const stock = gcf.functionFromEndpoint(endpoint);
      expect(stock.buildConfig.serviceAccount).toBeUndefined();
      const create = guard.guardedPayload(stock, new Map([[name, 'create']]), 'create');
      const update = guard.guardedPayload(stock, new Map([[name, 'update']]), 'update');
      await gcf.createFunction(create);
      await gcf.updateFunction(update);
      expect(post.mock.calls[0][1].buildConfig).toMatchObject({ serviceAccount: builder, source: endpoint.source });
      expect(patch.mock.calls[0][1].serviceConfig.serviceAccountEmail).toBe(runtime);
      expect(patch.mock.calls[0][2].queryParams.updateMask.split(',')).toContain('buildConfig.serviceAccount');
      expect(() => guard.guardedPayload(stock, new Map(), 'create')).toThrow('unapproved');
      expect(() => guard.guardedPayload({ ...stock, buildConfig: { serviceAccount: 'compute-default' } }, new Map([[name, 'create']]), 'create')).toThrow('unexpected build account');
      expect(() => guard.guardedPayload({ ...stock, buildConfig: { source: { storageSource: { bucket: 'foreign', object: 'source' } } } }, new Map([[name, 'create']]), 'create')).toThrow('source bucket');
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      patch.mockRestore();
      post.mockRestore();
    }
  });

  it('checks the actual Cloud Build account and serving runtime after mutation', async () => {
    const approved = new Map([[name, 'update']]);
    const readBuild = vi.fn().mockResolvedValue({ serviceAccount: builder, status: 'SUCCESS' });
    const ready = live.serviceConfig.revision;
    const run = {
      template: { serviceAccount: runtime },
      latestReadyRevision: `${runRef}/revisions/${ready}`,
      trafficStatuses: [{ revision: ready, percent: 100 }],
    };
    const readRun = vi.fn().mockResolvedValue(run);
    await guard.verifyDeployment(approved, inventory(live), { readBuild, readRun });
    expect(readBuild).toHaveBeenCalledWith(buildRef);
    expect(readRun).toHaveBeenCalledWith(runRef);
    readBuild.mockResolvedValueOnce({ serviceAccount: 'compute-default', status: 'SUCCESS' });
    await expect(guard.verifyDeployment(approved, inventory(live), { readBuild, readRun })).rejects.toThrow('successful build');
    readRun.mockResolvedValueOnce({ ...run, template: { serviceAccount: 'compute-default' } });
    await expect(guard.verifyDeployment(approved, inventory(live), { readBuild, readRun })).rejects.toThrow('serving');
  });

  it('blocks a whole unsafe plan before Fabricator can write and verifies accepted mutations', async () => {
    const createFunction = vi.fn();
    const api = { createFunction, updateFunction: vi.fn(), deleteFunction: vi.fn() };
    const listFunctions = vi.fn().mockResolvedValueOnce(inventory()).mockResolvedValueOnce(inventory(live));
    const prepare = vi.fn();
    const prepareModule = { prepare };
    class Fabricator {
      projectId = project;
      async applyPlan() {
        await api.createFunction({
          name,
          serviceConfig: { serviceAccountEmail: runtime },
          buildConfig: { source: endpoint.source },
        });
        return { results: [{ endpoint }] };
      }
    }
    const readBuild = vi.fn().mockResolvedValue({ serviceAccount: builder, status: 'SUCCESS' });
    const readRun = vi.fn().mockResolvedValue({
      template: { serviceAccount: runtime },
      latestReadyRevision: live.serviceConfig.revision,
      trafficStatuses: [{ revision: live.serviceConfig.revision, percent: 100 }],
    });
    const pause = vi.fn();
    const restore = guard.installGuard({ Fabricator, prepareModule, gcf: api, listFunctions, readBuild, readRun, pause });
    try {
      const fabricator = new Fabricator() as unknown as { applyPlan: (p: unknown) => Promise<void> };
      listFunctions.mockReset().mockResolvedValueOnce(inventory({ ...live, buildConfig: {} }));
      await expect(prepareModule.prepare({ projectId: project })).rejects.toThrow('build account');
      expect(prepare).not.toHaveBeenCalled();
      listFunctions.mockReset().mockResolvedValueOnce(inventory(live));
      await prepareModule.prepare({ projectId: project });
      expect(prepare).toHaveBeenCalledOnce();
      listFunctions.mockReset().mockResolvedValueOnce(inventory());
      await expect(fabricator.applyPlan(plan({ endpointsToUpdate: [{ endpoint, deleteAndRecreate: endpoint }] }))).rejects.toThrow('recreation');
      expect(createFunction).not.toHaveBeenCalled();
      listFunctions.mockReset().mockResolvedValueOnce(inventory()).mockResolvedValueOnce(inventory()).mockResolvedValueOnce(inventory(live));
      await fabricator.applyPlan(plan({ endpointsToCreate: [endpoint] }));
      expect(createFunction).toHaveBeenCalledOnce();
      expect(readBuild).toHaveBeenCalledOnce();
      expect(pause).toHaveBeenCalledOnce();
      expect(() => api.deleteFunction()).toThrow('deletion');
    } finally {
      restore();
    }
  });
});
