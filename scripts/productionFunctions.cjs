const { isDeepStrictEqual: equal } = require('node:util');
const manifest = require('./productionIdentity.json');
const { project, number, runtime, builder, region, functions } = manifest;
const parent = `projects/${project}/locations/${region}`;
const nameOf = (id) => `${parent}/functions/${id}`;
const ids = Object.keys(functions);
function check(ok, reason) {
  if (!ok) throw new Error('Production guard: ' + reason);
}

function checkJob(job, id) {
  const spec = functions[id];
  check(
    spec?.type === 'scheduler' &&
      job.name === `${parent}/jobs/firebase-schedule-${id}-${region}` &&
      job.schedule === spec.schedule &&
      job.timeZone === spec.timeZone &&
      job.attemptDeadline === '180s' &&
      !job.retryConfig &&
      job.httpTarget?.uri?.replace(/\/$/, '') === spec.uri.replace(/\/$/, '') &&
      job.httpTarget.httpMethod === 'POST' &&
      equal(job.httpTarget.oidcToken, { serviceAccountEmail: runtime }),
    'Scheduler drift ' + id
  );
}

function checkConfig(fn, id, sha) {
  const spec = functions[id];
  const config = fn.serviceConfig;
  const build = fn.buildConfig;
  check(
    spec &&
      fn.name === nameOf(id) &&
      build.runtime === manifest.node &&
      build.entryPoint === id &&
      config.serviceAccountEmail === runtime &&
      fn.labels?.commit_sha === sha &&
      fn.labels.commit_dirty === 'false',
    'identity/provenance ' + id
  );
  const profile = manifest.profiles[spec.profile];
  for (const [key, value] of Object.entries(profile)) {
    const actual = config[key] ?? (key === 'ingressSettings' ? 'ALLOW_ALL' : undefined);
    check(actual === value, id + ' ' + key);
  }
  check(
    !config.minInstanceCount &&
      !config.vpcConnector &&
      !config.directVpcNetworkInterface &&
      !config.secretVolumes?.length &&
      config.allTrafficOnLatestRevision !== false &&
      equal(config.secretEnvironmentVariables ?? [], spec.secret ? [manifest.secret] : []),
    'runtime options/secrets ' + id
  );
  const env = config.environmentVariables ?? {};
  check(
    !JSON.stringify(env).includes('ski-school-staging') &&
      (!env.GCLOUD_PROJECT || env.GCLOUD_PROJECT === project) &&
      (!env.FIREBASE_CONFIG || JSON.parse(env.FIREBASE_CONFIG).projectId === project),
    'environment ' + id
  );
  check(
    (fn.labels['deployment-scheduled'] === 'true') === (spec.type === 'scheduler'),
    'schedule type ' + id
  );
  const event = fn.eventTrigger;
  if (spec.type !== 'eventarc') return check(!event, 'unexpected Eventarc ' + id);
  check(
    event?.eventType === spec.eventType &&
      event.serviceAccountEmail === runtime &&
      event.triggerRegion === manifest.eventRegion &&
      !event.channel &&
      !event.pubsubTopic &&
      event.retryPolicy === 'RETRY_POLICY_RETRY' &&
      event.eventFilters?.length === 3 &&
      ['database', 'namespace', 'document'].every((attribute) =>
        event.eventFilters.some(
          (f) =>
            f.attribute === attribute &&
            (attribute === 'document'
              ? f.operator === 'match-path-pattern' && f.value === spec.document
              : !f.operator && f.value === '(default)')
        )
      ),
    'Eventarc drift ' + id
  );
}

function makePolicy(approval, readRevision) {
  const { operations, baseline, sha } = approval;
  const attempted = new Set();
  let source;
  const validateBaseline = (current) => {
    check(current.size === Object.keys(baseline.functions).length, 'fleet size changed');
    for (const [name, fn] of current) {
      const id = name.split('/').at(-1);
      check(
        name === nameOf(id) &&
          baseline.functions[id] &&
          fn.environment === 'GEN_2' &&
          fn.state === 'ACTIVE' &&
          fn.serviceConfig.revision === baseline.functions[id].revision &&
          fn.buildConfig.serviceAccount === builder &&
          fn.serviceConfig.serviceAccountEmail === runtime,
        'baseline drift ' + id
      );
    }
  };
  return {
    project,
    number,
    baseline: validateBaseline,
    endpoint(endpoint, operation) {
      const id = endpoint.id;
      const spec = functions[id];
      check(
        spec && operations[id] === { create: 'CREATE', update: 'PATCH', skip: 'SKIP' }[operation],
        'unapproved plan ' + id
      );
      check(
        !endpoint.serviceAccount || endpoint.serviceAccount === runtime,
        'foreign runtime ' + id
      );
      endpoint.serviceAccount = runtime;
      check(
        !endpoint.taskQueueTrigger &&
          !endpoint.blockingTrigger &&
          !endpoint.vpc &&
          (spec.type === 'scheduler'
            ? endpoint.scheduleTrigger?.schedule === spec.schedule &&
              endpoint.scheduleTrigger.timeZone === spec.timeZone &&
              !endpoint.scheduleTrigger.retryConfig
            : !endpoint.scheduleTrigger),
        'trigger ' + id
      );
      checkConfig(
        require('firebase-tools/lib/gcp/cloudfunctionsv2').functionFromEndpoint(endpoint),
        id,
        sha
      );
    },
    plan(plan, approved, current) {
      validateBaseline(current);
      check(
        !plan.serviceAccountToCreate &&
          !plan.serviceAccountToDelete &&
          !plan.rolesToAdd?.length &&
          !plan.rolesToRemove?.length &&
          !Object.keys(plan.secretAccessPlan ?? {}).length &&
          approved.size === ids.length &&
          ids.every((id) => approved.has(nameOf(id))),
        'expanded or incomplete plan'
      );
    },
    payload(fn, operation) {
      const id = fn.name.split('/').at(-1);
      check(
        operations[id] === (operation === 'create' ? 'CREATE' : 'PATCH') && !attempted.has(id),
        'unexpected write ' + id
      );
      checkConfig(fn, id, sha);
      check(
        source && equal(source, fn.buildConfig.source.storageSource),
        'source does not match upload'
      );
      check(
        !fn.buildConfig.workerPool &&
          !fn.buildConfig.dockerRepository &&
          !Object.keys(fn.buildConfig.environmentVariables ?? {}).length &&
          equal(Object.keys(fn.buildConfig.source), ['storageSource']),
        'build overrides ' + id
      );
      attempted.add(id);
    },
    fleet(current) {
      check(
        current.size === ids.length && ids.every((id) => current.has(nameOf(id))),
        'unexpected fleet'
      );
    },
    async revision(fn, run, build) {
      const id = fn.name.split('/').at(-1);
      checkConfig(fn, id, sha);
      const revision = fn.serviceConfig.revision;
      check(
        (operations[id] === 'SKIP') === (baseline.functions[id]?.revision === revision),
        'revision drift ' + id
      );
      const resource = run.latestReadyRevision;
      check(
        [project, number].some(
          (p) =>
            resource ===
            `projects/${p}/locations/${region}/services/${id.toLowerCase()}/revisions/${revision}`
        ),
        'unexpected revision ' + id
      );
      const live = await readRevision(resource);
      const image = live.containers?.[0]?.image;
      check(
        live.name === resource &&
          live.serviceAccount === runtime &&
          live.labels?.commit_sha === sha &&
          live.labels.commit_dirty === 'false' &&
          image?.startsWith(`${region}-docker.pkg.dev/${project}/gcf-artifacts/`) &&
          /@sha256:[a-f0-9]{64}$/.test(image) &&
          build.name === fn.buildConfig.build &&
          (!build.results?.images?.length ||
            build.results.images.some((item) => item.digest === image.split('@')[1])),
        'revision/image mismatch ' + id
      );
    },
    async preview(context, payload) {
      const {
        createDeploymentPlan,
      } = require('firebase-tools/lib/deploy/functions/release/planner');
      check(
        Object.keys(payload.functions).join() === 'default' && !payload.extensions,
        'unexpected codebase'
      );
      const plan = await createDeploymentPlan({
        ...payload.functions.default,
        codebase: 'default',
        projectId: project,
        filters: context.filters,
      });
      return { default: plan };
    },
    install() {
      const { Client } = require('firebase-tools/lib/apiv2');
      const request = Client.prototype.request;
      Client.prototype.request = function (options) {
        const host = new URL(this.opts.urlPrefix).hostname;
        const path = options.path;
        if (!['GET', 'HEAD', 'OPTIONS'].includes(options.method)) {
          check(
            !/:(setIamPolicy|enable|batchEnable|generateServiceIdentity)/i.test(path) &&
              options.method !== 'DELETE' &&
              (!/^(iam|serviceusage|eventarc|run|cloudresourcemanager|secretmanager|artifactregistry)\./.test(
                host
              ) ||
                /:(getIamPolicy|testIamPermissions)$/.test(path)),
            'unapproved infrastructure write ' + host
          );
          if (host === 'cloudscheduler.googleapis.com') {
            const id = ids.find(
              (key) =>
                options.body?.name === parent + '/jobs/firebase-schedule-' + key + '-' + region
            );
            check(
              attempted.has(id) &&
                options.method === (operations[id] === 'CREATE' ? 'POST' : 'PATCH'),
              'unapproved Scheduler operation'
            );
            checkJob(options.body, id);
          }
        }
        return request.call(this, options);
      };
      const build = require('firebase-tools/lib/deploy/functions/build');
      const backend = require('firebase-tools/lib/deploy/functions/backend');
      const resolve = build.resolveBackend;
      build.resolveBackend = async (...args) => {
        const result = await resolve(...args);
        for (const endpoint of backend.allEndpoints(result.backend)) {
          check(
            endpoint.project === project &&
              endpoint.region === region &&
              Object.hasOwn(functions, endpoint.id) &&
              (!endpoint.serviceAccount || endpoint.serviceAccount === runtime),
            'unapproved discovery ' + endpoint.id
          );
          endpoint.serviceAccount = runtime;
          endpoint.timeoutSeconds ??= 60;
        }
        return result;
      };
      const gcf = require('firebase-tools/lib/gcp/cloudfunctionsv2');
      const generate = gcf.generateUploadUrl;
      gcf.generateUploadUrl = async (target, location) => {
        check(target === project && location === region && !source, 'unexpected upload');
        const result = await generate(target, location);
        source = structuredClone(result.storageSource);
        check(
          source?.object &&
            new URL(result.uploadUrl).hostname.endsWith('.googleapis.com') &&
            [
              'gcf-v2-sources-' + number + '-' + region,
              'gcf-v2-uploads-' + number + '.' + region + '.cloudfunctions.appspot.com',
            ].includes(source.bucket),
          'unexpected source'
        );
        return result;
      };
      const scheduler = require('firebase-tools/lib/gcp/cloudscheduler');
      const send = scheduler.createOrReplaceJob;
      scheduler.deleteJob = () => {
        throw new Error('Scheduler DELETE blocked');
      };
      scheduler.createOrReplaceJob = (job) => {
        const id = ids.find(
          (key) => job.name === `${parent}/jobs/firebase-schedule-${key}-${region}`
        );
        check(attempted.has(id), 'unapproved Scheduler change');
        checkJob(job, id);
        return send(job);
      };
    },
  };
}

module.exports = { makePolicy, checkConfig, checkJob, nameOf, check };

if (require.main === module) {
  (async () => {
    const {
      readApproval,
      validateCheckout,
      validatePlan,
      productionReader,
      liveGate,
      checkArtifact,
    } = await import('./productionRelease.mjs');
    const approval = readApproval(process.env);
    check(
      ['full', 'functions'].includes(approval.scope) &&
        process.env.CARVE_FUNCTION_PHASE === approval.sha &&
        process.argv.length === 2,
      'use runReleaseCommand'
    );
    validateCheckout(approval, approval.scope, process.env);
    validatePlan(approval);
    checkArtifact('functions', approval.sha);
    await liveGate(approval, await productionReader(), 'child', {});
    const { Client } = require('firebase-tools/lib/apiv2');
    const run = new Client({
      urlPrefix: 'https://run.googleapis.com',
      apiVersion: 'v2',
      auth: true,
    });
    const policy = makePolicy(approval, async (name) => (await run.get(name)).body);
    const preview = policy.preview;
    policy.preview = async (...args) => {
      check(equal(readApproval(process.env), approval), 'Approval changed before upload');
      validatePlan(approval);
      validateCheckout(approval, approval.scope, process.env);
      checkArtifact('functions', approval.sha);
      return preview(...args);
    };
    require('./stagingFunctionsDeploy.cjs').launch('functions', policy);
  })().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
