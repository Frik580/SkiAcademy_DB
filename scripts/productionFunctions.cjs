const { isDeepStrictEqual: equal } = require('node:util');
const manifest = require('./productionIdentity.json');
const {
  addInvoker,
  verifyInvoker,
  oldRuntime,
  oldBuilder,
  serviceOf,
  jobOf,
  runtimeMember,
} = require('./productionInitial.cjs');
const { project, number, runtime, builder, region, functions } = manifest;
const parent = `projects/${project}/locations/${region}`;
const nameOf = (id) => `${parent}/functions/${id}`;
const runServicesOf = (id) => [
  serviceOf(id),
  `projects/${number}/locations/${region}/services/${id.toLowerCase()}`,
];
const ids = Object.keys(functions);
function check(ok, reason) {
  if (!ok) throw new Error('Production guard: ' + reason);
}

function checkJob(job, id, identity = runtime, audience = job.httpTarget?.oidcToken?.audience) {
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
      (audience == null || audience === spec.uri) &&
      equal(job.httpTarget.oidcToken, {
        serviceAccountEmail: identity,
        ...(audience == null ? {} : { audience }),
      }),
    'Scheduler drift ' + id
  );
}

function checkConfig(fn, id, sha, { identity = runtime, live = false } = {}) {
  const spec = functions[id];
  const config = fn.serviceConfig;
  const build = fn.buildConfig;
  check(
    spec &&
      fn.name === nameOf(id) &&
      build.runtime === manifest.node &&
      build.entryPoint === id &&
      config.serviceAccountEmail === identity &&
      fn.labels?.commit_sha === sha &&
      fn.labels.commit_dirty === 'false',
    'identity/provenance ' + id
  );
  const profile = manifest.profiles[spec.profile];
  for (const [key, value] of Object.entries(profile)) {
    const actual = config[key] ?? (key === 'ingressSettings' ? 'ALLOW_ALL' : undefined);
    // The audited legacy optimizer serves with concurrency 80. The candidate uses 4.
    const expected =
      live &&
      identity === oldRuntime &&
      id === 'optimizeImage' &&
      key === 'maxInstanceRequestConcurrency'
        ? 80
        : value;
    check(actual === expected, id + ' ' + key);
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
      event.serviceAccountEmail === identity &&
      event.triggerRegion === manifest.eventRegion &&
      !event.channel &&
      (!event.pubsubTopic ||
        (live && event.pubsubTopic.startsWith(`projects/${project}/topics/`))) &&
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
  const initial = approval.mode === 'initial';
  const attempted = new Set();
  const cliInvokers = new Set();
  const cliJobs = new Set();
  let source;
  let finishInitial;
  const active = () => {
    if (initial) check(Date.parse(approval.expiresAt) > Date.now(), 'initial approval expired');
  };
  const existing = (fn, name) => {
    const id = name.split('/').at(-1);
    check(
      name === nameOf(id) &&
        baseline.functions[id] &&
        fn?.name === name &&
        fn.environment === 'GEN_2' &&
        fn.state === 'ACTIVE' &&
        fn.serviceConfig?.revision === baseline.functions[id].revision &&
        runServicesOf(id).includes(fn.serviceConfig?.service) &&
        (!initial || fn.updateTime === baseline.functions[id].updateTime) &&
        fn.buildConfig?.serviceAccount === (initial ? oldBuilder : builder) &&
        fn.serviceConfig?.serviceAccountEmail === (initial ? oldRuntime : runtime),
      'baseline drift ' + id
    );
  };
  const validateBaseline = (current) => {
    check(current.size === Object.keys(baseline.functions).length, 'fleet size changed');
    for (const [name, fn] of current) existing(fn, name);
  };
  return {
    project,
    number,
    baseline: validateBaseline,
    existing,
    async afterVerify() {
      if (initial) await finishInitial();
    },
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
          !endpoint.dataConnectGraphqlTrigger &&
          !endpoint.vpc &&
          (spec.type === 'scheduler'
            ? endpoint.scheduleTrigger?.schedule === spec.schedule &&
              endpoint.scheduleTrigger.timeZone === spec.timeZone &&
              !endpoint.scheduleTrigger.retryConfig
            : !endpoint.scheduleTrigger),
        'trigger ' + id
      );
      if (initial && operations[id] === 'CREATE' && spec.type === 'http') {
        check(
          ['chatMessagesStream', 'protectedImages'].includes(id)
            ? endpoint.httpsTrigger &&
                (!endpoint.httpsTrigger.invoker || equal(endpoint.httpsTrigger.invoker, ['public']))
            : endpoint.callableTrigger && !endpoint.httpsTrigger,
          'initial HTTP trigger contract ' + id
        );
      }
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
      active();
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
      checkConfig(fn, id, sha, { live: true });
      const revision = fn.serviceConfig.revision;
      check(
        (operations[id] === 'SKIP') === (baseline.functions[id]?.revision === revision),
        'revision drift ' + id
      );
      const resource = run.latestReadyRevision;
      check(
        runServicesOf(id).some((service) => resource === `${service}/revisions/${revision}`),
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
          active();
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
            check(!initial, 'initial Scheduler write must use the OIDC transition');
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
        if (initial) {
          check(!cliJobs.has(id), 'duplicate Scheduler operation ' + id);
          cliJobs.add(id);
          return Promise.resolve();
        }
        return send(job);
      };
      const run = require('firebase-tools/lib/gcp/run');
      const admin = new Client({
        urlPrefix: 'https://run.googleapis.com',
        apiVersion: 'v2',
        auth: true,
      });
      const inspect = async (service) => {
        const { body: state } = await admin.get('/' + service);
        check(state.name === service, 'unexpected Cloud Run service ' + service);
        const { body: policy } = await admin.get('/' + service + ':getIamPolicy', {
          queryParams: { 'options.requestedPolicyVersion': '3' },
        });
        return { run: state, policy };
      };
      for (const [method, type, members] of [
        ['setInvokerCreate', 'http', ['public']],
        ['setInvokerUpdate', 'scheduler', [runtime]],
      ]) {
        if (!initial && method === 'setInvokerCreate') continue;
        const original = run[method];
        run[method] = async (target, service, invoker) => {
          const id = ids.find(
            (key) =>
              service === serviceOf(key) ||
              service === serviceOf(key).replace('projects/' + project, 'projects/' + number)
          );
          if (!initial && functions[id]?.type !== 'scheduler') {
            return original(target, service, invoker);
          }
          check(
            target === project &&
              functions[id]?.type === type &&
              attempted.has(id) &&
              operations[id] === (type === 'http' ? 'CREATE' : 'PATCH') &&
              equal(invoker, members) &&
              !cliInvokers.has(id),
            'unapproved CLI invoker operation ' + service
          );
          if (!initial) {
            const { run: state, policy } = await inspect(serviceOf(id));
            verifyInvoker(state, policy, runtimeMember, true, check);
          }
          cliInvokers.add(id);
        };
      }
      if (!initial) return;
      const jobs = new Client({
        urlPrefix: 'https://cloudscheduler.googleapis.com',
        apiVersion: 'v1',
        auth: true,
      });
      finishInitial = async () => {
        const scheduled = ids.filter((id) => functions[id].type === 'scheduler');
        check(
          cliJobs.size === scheduled.length &&
            [
              ...scheduled,
              ...manifest.initialCreates.filter((id) => functions[id].type === 'http'),
            ].every((id) => cliInvokers.has(id)),
          'incomplete managed CLI operations'
        );
        for (const id of scheduled) {
          const path = '/' + jobOf(id);
          const { body: old } = await jobs.get(path);
          const approved = baseline.jobs[id];
          check(
            old.state === 'ENABLED' && old.userUpdateTime === approved.userUpdateTime,
            'Scheduler baseline drift ' + id
          );
          checkJob(old, id, oldRuntime, approved.audience ?? null);
          const httpTarget = {
            ...old.httpTarget,
            oidcToken: { ...old.httpTarget.oidcToken, serviceAccountEmail: runtime },
          };
          active();
          await request.call(jobs, {
            method: 'PATCH',
            path,
            queryParams: { updateMask: 'httpTarget' },
            body: { httpTarget },
          });
          const { body: current } = await jobs.get(path);
          checkJob(current, id, runtime, approved.audience ?? null);
          check(
            current.state === old.state && equal(current.httpTarget, httpTarget),
            'unexpected Scheduler delta ' + id
          );
        }
        for (const id of [...manifest.initialCreates].sort(
          (a, b) => Number(functions[a].type === 'http') - Number(functions[b].type === 'http')
        )) {
          const delta = approval.invokers[id];
          await addInvoker(
            delta,
            inspect,
            (service, policy) =>
              request.call(admin, {
                method: 'POST',
                path: '/' + service + ':setIamPolicy',
                body: { policy, updateMask: 'bindings,etag' },
              }),
            check,
            active
          );
        }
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
