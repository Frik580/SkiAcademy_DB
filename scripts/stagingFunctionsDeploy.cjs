// Keep Firebase's discovery, packaging, triggers and release flow. Guard its pinned Gen 2 write boundary.
const { setTimeout: wait } = require('node:timers/promises');

const CLI_VERSION = '15.34.1';
const STAGE = 'ski-school-staging';
const GUARDED_RELEASE = 'CARVE_STAGING_FUNCTIONS_GUARD';
function requireCondition(condition, message) {
  if (!condition) {
    const { FirebaseError } = require('firebase-tools/lib/error');
    throw new FirebaseError(`Functions deploy guard: ${message}`);
  }
}
function createGuard(policy) {
  const PROJECT = policy?.project ?? STAGE;
  const PROJECT_NUMBER = policy?.number ?? '1005648185457';
  const REGION = 'us-central1';
  const PARENT = `projects/${PROJECT}/locations/${REGION}`;
  const RUNTIME = `carve-functions-runtime@${PROJECT}.iam.gserviceaccount.com`;
  const BUILDER_EMAIL = `carve-functions-build@${PROJECT}.iam.gserviceaccount.com`;
  const BUILDER = `projects/${PROJECT}/serviceAccounts/${BUILDER_EMAIL}`;
  class IdentityPending extends Error {}

  function functionName(endpoint) {
    requireCondition(
      endpoint?.platform === 'gcfv2' &&
        endpoint.project === PROJECT &&
        endpoint.region === REGION &&
        endpoint.codebase === 'default' &&
        /^[A-Za-z][A-Za-z0-9_-]*$/.test(endpoint.id ?? ''),
      policy
        ? 'expected a production Gen 2 Function'
        : 'expected a staging Gen 2 Function in us-central1/default'
    );
    return `${PARENT}/functions/${endpoint.id}`;
  }

  function verifyConfiguration(fn, name) {
    requireCondition(
      fn?.name === name && fn.environment === 'GEN_2' && fn.state === 'ACTIVE',
      `${name} is missing or inactive`
    );
    requireCondition(
      fn.buildConfig?.serviceAccount === BUILDER,
      `${name} has an unexpected build account`
    );
    requireCondition(
      fn.serviceConfig?.serviceAccountEmail === RUNTIME,
      `${name} has an unexpected runtime account`
    );
  }

  function indexFunctions(inventory) {
    requireCondition(
      Array.isArray(inventory?.functions) &&
        Array.isArray(inventory.unreachable) &&
        !inventory.unreachable.length,
      'incomplete live Functions inventory'
    );
    const functions = new Map(inventory.functions.map((fn) => [fn.name, fn]));
    requireCondition(
      functions.size === inventory.functions.length,
      'duplicate Function in live inventory'
    );
    return functions;
  }

  function approvePlan(plan, inventory, selectedName) {
    const existing = indexFunctions(inventory);
    const approved = new Map();
    const add = (endpoint, operation) => {
      const name = functionName(endpoint);
      policy?.endpoint(endpoint, operation);
      requireCondition(!approved.has(name), `duplicate planned action for ${name}`);
      requireCondition(
        endpoint.serviceAccount === RUNTIME,
        `${name} must explicitly select the configured runtime`
      );
      if (operation === 'create') {
        requireCondition(!existing.has(name), `${name} already exists; CREATE blocked`);
      } else if (policy?.existing) {
        policy.existing(existing.get(name), name);
      } else {
        verifyConfiguration(existing.get(name), name);
      }
      approved.set(name, operation);
    };
    requireCondition(
      Object.keys(plan ?? {}).join(',') === 'default',
      'unexpected deployment codebase'
    );
    requireCondition(plan.default.regionalChangesets, 'missing Firebase regional change sets');
    for (const change of Object.values(plan.default.regionalChangesets)) {
      requireCondition(
        [
          change.endpointsToCreate,
          change.endpointsToUpdate,
          change.endpointsToDelete,
          change.endpointsToSkip,
        ].every(Array.isArray),
        'unrecognized Firebase deployment plan'
      );
      requireCondition(
        change.endpointsToDelete.length === 0,
        'Function deletion is blocked in this release'
      );
      for (const update of change.endpointsToUpdate) {
        requireCondition(
          !update.deleteAndRecreate,
          'Function recreation is blocked in this release'
        );
        add(update.endpoint, 'update');
      }
      for (const endpoint of change.endpointsToCreate) add(endpoint, 'create');
      for (const endpoint of change.endpointsToSkip) add(endpoint, 'skip');
    }
    requireCondition(approved.size > 0, 'no Functions were selected');
    requireCondition(
      !selectedName || (approved.size === 1 && approved.has(selectedName)),
      'Firebase plan exceeds the selected Function'
    );
    policy?.plan(plan.default, approved, existing);
    return approved;
  }

  function guardedPayload(fn, approved, operation) {
    const name = fn?.name;
    requireCondition(approved?.get(name) === operation, `unapproved ${operation} for ${name}`);
    requireCondition(
      fn.serviceConfig?.serviceAccountEmail === RUNTIME,
      `${name} would change the configured runtime`
    );
    requireCondition(
      fn.buildConfig?.serviceAccount === undefined || fn.buildConfig.serviceAccount === BUILDER,
      `${name} would set an unexpected build account`
    );
    const source = fn.buildConfig?.source?.storageSource;
    requireCondition(
      source?.object &&
        [
          `gcf-v2-sources-${PROJECT_NUMBER}-${REGION}`,
          `gcf-v2-uploads-${PROJECT_NUMBER}.${REGION}.cloudfunctions.appspot.com`,
        ].includes(source.bucket),
      `${name} has an unrecognized configured source bucket`
    );
    policy?.payload(fn, operation);
    return { ...fn, buildConfig: { ...fn.buildConfig, serviceAccount: BUILDER } };
  }

  async function verifyDeployment(approved, inventory, { readBuild, readRun }) {
    const functions = indexFunctions(inventory);
    policy?.fleet(functions);
    const builds = new Map();
    const entries = [...approved];
    for (let offset = 0; offset < entries.length; offset += 4) {
      await Promise.all(
        entries.slice(offset, offset + 4).map(async ([name, operation]) => {
          const fn = functions.get(name);
          if (!fn || fn.state !== 'ACTIVE')
            throw new IdentityPending(`${name} is not visible as ACTIVE yet`);
          verifyConfiguration(fn, name);
          if (!policy && operation === 'skip') return;
          const ref = fn.buildConfig.build;
          requireCondition(
            new RegExp(
              `^projects/(?:${PROJECT_NUMBER}|${PROJECT})/locations/${REGION}/builds/[0-9a-f-]+$`
            ).test(ref ?? ''),
            `${name} returned an invalid Cloud Build reference`
          );
          if (!builds.has(ref)) builds.set(ref, readBuild(ref));
          const service = fn.serviceConfig.service;
          const serviceId = name.split('/').at(-1).toLowerCase();
          requireCondition(
            service === `${PARENT}/services/${serviceId}` ||
              service === `projects/${PROJECT_NUMBER}/locations/${REGION}/services/${serviceId}`,
            `${name} returned an invalid Cloud Run service reference`
          );
          const [build, run] = await Promise.all([builds.get(ref), readRun(service)]);
          requireCondition(
            build?.status === 'SUCCESS' &&
              [BUILDER, `projects/${PROJECT_NUMBER}/serviceAccounts/${BUILDER_EMAIL}`].includes(
                build.serviceAccount
              ),
            `${name} has no successful build under the configured builder`
          );
          await policy?.revision(fn, run, build);
          const ready = run?.latestReadyRevision?.split('/').at(-1);
          const serving = run?.trafficStatuses?.filter((target) => target.percent > 0);
          requireCondition(
            !run?.template?.serviceAccount || run.template.serviceAccount === RUNTIME,
            `${name} has an unexpected serving runtime`
          );
          if (
            !ready ||
            ready !== fn.serviceConfig.revision?.split('/').at(-1) ||
            run.reconciling ||
            run.template?.serviceAccount !== RUNTIME ||
            serving?.length !== 1 ||
            serving[0].percent !== 100 ||
            serving[0].revision?.split('/').at(-1) !== ready
          ) {
            throw new IdentityPending(
              `${name} is not fully serving on the expected configured runtime revision`
            );
          }
        })
      );
    }
  }

  async function verifyAfterDeploy(approved, listFunctions, readers, pause) {
    for (const delay of [0, 2000, 5000, 10000, 15000]) {
      if (delay) await pause(delay);
      try {
        await verifyDeployment(approved, await listFunctions(), readers);
        return;
      } catch (error) {
        const status = error.status ?? error.context?.response?.status;
        const code = error.code ?? error.cause?.code;
        const retryable =
          error instanceof IdentityPending ||
          [404, 408, 429, 500, 502, 503, 504].includes(status) ||
          ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(code);
        if (!retryable || delay === 15000) throw error;
      }
    }
  }

  function installGuard({
    Fabricator,
    prepareModule,
    gcf,
    listFunctions,
    readBuild,
    readRun,
    selectedName,
    pause = wait,
  }) {
    let activePlan;
    let attempted;
    const prepare = prepareModule?.prepare;
    const apply = Fabricator.prototype.applyPlan;
    const create = gcf.createFunction;
    const update = gcf.updateFunction;
    const remove = gcf.deleteFunction;
    requireCondition(
      [apply, create, update, remove].every((method) => typeof method === 'function'),
      'Firebase release hooks have changed'
    );
    if (prepareModule) {
      requireCondition(typeof prepare === 'function', 'Firebase prepare hook has changed');
      prepareModule.prepare = async function (context, ...args) {
        requireCondition(context.projectId === PROJECT, 'unexpected Firebase prepare project');
        const current = indexFunctions(await listFunctions());
        if (policy) policy.baseline(current);
        else for (const [name, fn] of current) verifyConfiguration(fn, name);
        const result = await prepare.call(this, context, ...args);
        if (policy) {
          const plan = await policy.preview(context, args[1]);
          approvePlan(plan, await listFunctions(), selectedName);
        }
        return result;
      };
    }
    Fabricator.prototype.applyPlan = async function (plan) {
      requireCondition(
        !activePlan && this.projectId === PROJECT,
        'unexpected Firebase project or concurrent release'
      );
      activePlan = approvePlan(plan, await listFunctions(), selectedName);
      attempted = new Set();
      try {
        const summary = await apply.call(this, plan);
        if (summary.results.every((entry) => !entry.error)) {
          for (const [name, operation] of activePlan) {
            requireCondition(
              operation === 'skip' || attempted.has(name),
              `Firebase skipped the guarded write for ${name}`
            );
          }
          await verifyAfterDeploy(activePlan, listFunctions, { readBuild, readRun }, pause);
          await policy?.afterVerify?.();
          console.log(
            `Functions identities verified: ${attempted.size} deployments; ${activePlan.size - attempted.size} unchanged configurations.`
          );
        }
        return summary;
      } finally {
        activePlan = undefined;
        attempted = undefined;
      }
    };
    const guardWrite = (fn, operation, send) => {
      const payload = guardedPayload(fn, activePlan, operation);
      if (policy) requireCondition(!attempted.has(payload.name), 'duplicate production write');
      attempted.add(payload.name);
      return send(payload);
    };
    gcf.createFunction = (fn) => guardWrite(fn, 'create', create);
    gcf.updateFunction = (fn) => guardWrite(fn, 'update', update);
    gcf.deleteFunction = () => {
      throw new Error('Functions deploy guard: deletion blocked');
    };
    return () => {
      Fabricator.prototype.applyPlan = apply;
      if (prepareModule) prepareModule.prepare = prepare;
      gcf.createFunction = create;
      gcf.updateFunction = update;
      gcf.deleteFunction = remove;
    };
  }

  return { approvePlan, guardedPayload, installGuard, verifyDeployment };
}

function checkPredeploy(env) {
  function requireMarker(condition, message) {
    if (!condition) throw new Error(`Functions deploy guard: ${message}`);
  }
  requireMarker(env.GCLOUD_PROJECT, 'Firebase predeploy did not provide the project ID');
  if (env.GCLOUD_PROJECT === STAGE) {
    requireMarker(
      env[GUARDED_RELEASE] === CLI_VERSION,
      'use the guarded staging Functions release'
    );
  } else if (env.GCLOUD_PROJECT === 'ski-school-8f3ca') {
    requireMarker(
      env.CARVE_PRODUCTION_FUNCTIONS_GUARD === CLI_VERSION,
      'use the guarded production Functions release'
    );
  }
}

function functionsSelector(args) {
  if (args.length === 0) return 'functions';
  requireCondition(
    args.length === 2 && args[0] === '--function' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(args[1]),
    'expected a single Function ID after --function'
  );
  return `functions:${args[1]}`;
}

function main() {
  if (process.argv.length === 3 && process.argv[2] === '--check-predeploy') {
    try {
      checkPredeploy(process.env);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  const only = functionsSelector(process.argv.slice(2));
  launch(only);
}

function launch(only, policy) {
  const PROJECT = policy?.project ?? STAGE;
  const PARENT = 'projects/' + PROJECT + '/locations/us-central1';
  const version = require('firebase-tools/package.json').version;
  requireCondition(
    version === CLI_VERSION,
    `Firebase CLI ${version} requires guard and wire-test review`
  );
  const api = require('firebase-tools/lib/api');
  const experiments = require('firebase-tools/lib/experiments');
  experiments.enableExperimentsFromCliEnvVariable();
  requireCondition(
    api.functionsV2Origin() === 'https://cloudfunctions.googleapis.com' &&
      !experiments.isEnabled('functionsrunapionly'),
    'unsupported Functions API transport'
  );
  const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
  const prepareModule = require('firebase-tools/lib/deploy/functions/prepare');
  const { Fabricator } = require('firebase-tools/lib/deploy/functions/release/fabricator');
  const { Client } = require('firebase-tools/lib/apiv2');
  const build = new Client({
    urlPrefix: 'https://cloudbuild.googleapis.com',
    apiVersion: 'v1',
    auth: true,
  });
  const run = new Client({ urlPrefix: 'https://run.googleapis.com', apiVersion: 'v2', auth: true });
  policy?.install();
  createGuard(policy).installGuard({
    Fabricator,
    prepareModule,
    gcf,
    // Production selection is enforced by the approved plan, never by a CLI argument.
    selectedName:
      policy || only === 'functions' ? undefined : `${PARENT}/functions/${process.argv[3]}`,
    listFunctions: () => gcf.listAllFunctions(PROJECT),
    readBuild: async (name) => (await build.get(name)).body,
    readRun: async (name) => (await run.get(name)).body,
  });
  const firebase = require.resolve('firebase-tools/lib/bin/firebase.js');
  process.env[policy ? 'CARVE_PRODUCTION_FUNCTIONS_GUARD' : GUARDED_RELEASE] = CLI_VERSION;
  process.env.CARVE_RELEASE = '1';
  process.argv = [process.execPath, firebase, 'deploy', '--project', PROJECT, '--only', only];
  require(firebase);
}

module.exports = {
  CLI_VERSION,
  checkPredeploy,
  functionsSelector,
  createGuard,
  launch,
  ...createGuard(),
};
if (require.main === module) main();
