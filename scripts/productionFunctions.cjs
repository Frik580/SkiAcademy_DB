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
const transitions = require('./productionTransition.cjs');
const { createBatches } = require('./productionBatches.cjs');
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

// The Firebase CLI builds the job of a Function it has just created from that Function's
// cloudfunctions.net URL (fabricator: endpoint.uri = resultFunction.url) and leaves the OIDC
// audience to Scheduler. Every Production job calls the run.app URL in the manifest instead.
// Only a job the approved transition names, only on its CREATE and only from exactly that CLI URL
// is moved to the manifest URL and audience; checkJob then judges the whole job as always.
function normalizeTransitionJob(job, id, transition, operations) {
  if (!transition?.schedulerTargets?.includes(id) || operations?.[id] !== 'CREATE') return job;
  const spec = functions[id];
  const target = job.httpTarget;
  const cli = `https://${region}-${project}.cloudfunctions.net/${id}`;
  const known = [cli, spec?.uri];
  check(
    spec?.type === 'scheduler' &&
      transition.creates.includes(id) &&
      job.name === `${parent}/jobs/firebase-schedule-${id}-${region}` &&
      known.includes(target?.uri) &&
      (target.oidcToken?.audience === undefined || target.oidcToken.audience === target.uri),
    'unexpected Scheduler target ' + id
  );
  return {
    ...job,
    httpTarget: {
      ...target,
      uri: spec.uri,
      oidcToken: { ...target.oidcToken, audience: spec.uri },
    },
  };
}

// The memory of the Cloud Run template or revision itself. The Functions API reports its own copy, and
// nothing guarantees that a direct Cloud Run edit reaches it.
function checkServedMemory(id, containers, { unwritten = false } = {}) {
  const key = 'availableMemory';
  const expected = manifest.profiles[functions[id].profile][key];
  const actual = containers?.[0]?.resources?.limits?.memory;
  check(
    actual === expected || (unwritten && transitions.isOldValue(id, key, actual, expected)),
    id + ' Cloud Run memory ' + actual
  );
}

// unwritten: the release has not written this Function, so a pinned option may still be old.
function checkConfig(fn, id, sha, { identity = runtime, live = false, unwritten = false } = {}) {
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
    check(
      actual === expected || (unwritten && transitions.isOldValue(id, key, actual, expected)),
      id + ' ' + key
    );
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

function makePolicy(approval, readRevision, revalidate = () => {}, { pause } = {}) {
  const { operations, baseline, sha } = approval;
  // CA-OPS-01: a skipped Function keeps its own deployed commit. Every other target gets sha.
  const expected = (id) => (operations[id] === 'SKIP' ? baseline.functions[id].sha : sha);
  // After a refused update the Function keeps the label of the commit it does not run.
  const labelled = (id) =>
    operations[id] === 'SKIP' ? (baseline.functions[id].labelSha ?? expected(id)) : sha;
  // A planned release passes only its targets to Firebase. Skipped Functions are not in the plan.
  const selective = approval.scope === 'release';
  const required = ids.filter((id) => operations[id] !== 'SKIP');
  const initial = approval.mode === 'initial';
  const transition = approval.transition;
  if (transition) transitions.validateTransition(approval, check);
  const attempted = new Set();
  const cliInvokers = new Set();
  const cliJobs = new Set();
  let source;
  let upload;
  const sent = new Set();
  let finishInitial;
  let finishTransition;
  let identities;
  let secretVerified = false;
  const expectedSecret = { [manifest.secret.secret]: [runtime] };
  const active = () => {
    check(Date.parse(approval.expiresAt) > Date.now(), 'approval expired');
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
      if (transition) await finishTransition();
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
              (!endpoint.scheduleTrigger.retryConfig ||
                equal(endpoint.scheduleTrigger.retryConfig, {}))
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
          (!Object.keys(plan.secretAccessPlan ?? {}).length ||
            (initial && secretVerified && equal(plan.secretAccessPlan, expectedSecret))) &&
          (selective
            ? approved.size === required.length &&
              required.every((id) => approved.has(nameOf(id))) &&
              equal(approval.functionTargets, required)
            : approved.size === ids.length && ids.every((id) => approved.has(nameOf(id)))),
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
      checkConfig(fn, id, labelled(id), { live: true, unwritten: operations[id] === 'SKIP' });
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
          live.labels?.commit_sha === expected(id) &&
          live.labels.commit_dirty === 'false' &&
          image?.startsWith(`${region}-docker.pkg.dev/${project}/gcf-artifacts/`) &&
          /@sha256:[a-f0-9]{64}$/.test(image) &&
          build.name === fn.buildConfig.build &&
          (!build.results?.images?.length ||
            build.results.images.some((item) => item.digest === image.split('@')[1])),
        'revision/image mismatch ' + id
      );
      checkServedMemory(id, live.containers, { unwritten: operations[id] === 'SKIP' });
    },
    async preview(context, payload) {
      identities.complete();
      // 15.34.1 builds empty dynamic Extensions containers even for extensions: {}.
      if (equal(payload.extensions, {}) && equal(context.extensions, {})) {
        delete payload.extensions;
        delete context.extensions;
      }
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
      if (initial && equal(plan.secretAccessPlan, expectedSecret)) {
        // The planner compares runtime emails, not actual grants. The fabricator will
        // re-read this binding. A subsequent setIamPolicy is still forbidden.
        const { Client } = require('firebase-tools/lib/apiv2');
        const secrets = new Client({
          urlPrefix: 'https://secretmanager.googleapis.com',
          apiVersion: 'v1',
        });
        const { body } = await secrets.get(
          `projects/${number}/secrets/${manifest.secret.secret}:getIamPolicy`,
          {
            queryParams: { 'options.requestedPolicyVersion': '3' },
          }
        );
        check(
          body.etag &&
            body.etag === baseline.iamPolicyEtags?.secret &&
            body.bindings?.some(
              (b) =>
                b.role === 'roles/secretmanager.secretAccessor' &&
                !b.condition &&
                Array.isArray(b.members) &&
                b.members.includes(runtimeMember)
            ),
          'secret IAM drift'
        );
        secretVerified = true;
      }
      return { default: plan };
    },
    install() {
      const { Client } = require('firebase-tools/lib/apiv2');
      const request = Client.prototype.request;
      const artifacts = require('firebase-tools/lib/functions/artifacts');
      const inspectCleanup = artifacts.checkCleanupPolicy;
      artifacts.checkCleanupPolicy = async (target, locations) => {
        check(target === project && equal(locations, [region]), 'unexpected artifact repository');
        const result = await inspectCleanup(target, locations);
        check(
          equal(result.locationsWithErrors, []) &&
            (equal(result.locationsToSetup, []) || equal(result.locationsToSetup, [region])),
          'artifact cleanup inspection failed'
        );
        // Keep the actual repository read. Optional cleanup configuration is out of scope.
        if (result.locationsToSetup.length)
          console.warn('Skipping unapproved artifact cleanup setup');
        return { ...result, locationsToSetup: [] };
      };
      identities = require('./productionServiceIdentity.cjs').identityGuard(
        approval,
        check,
        revalidate
      );
      Client.prototype.request = function (options) {
        const host = new URL(this.opts.urlPrefix).hostname;
        const path = options.path;
        if (/generateServiceIdentity/i.test(path)) return identities.send(this, options, request);
        if (!['GET', 'HEAD', 'OPTIONS'].includes(options.method)) {
          const target = path.replace(/^\//, '');
          const api = (service, version) =>
            this.opts.urlPrefix === 'https://' + service + '.googleapis.com' &&
            this.opts.apiVersion === version;
          const post = options.method === 'POST';
          // A post-operation IAM read must still run if the approval expired in flight.
          if (!(
            post &&
            api('cloudresourcemanager', 'v1') &&
            target === `projects/${project}:getIamPolicy`
          ))
            active();
          const id = options.body?.name?.split('/').at(-1);
          const functionWrite =
            api('cloudfunctions', 'v2') &&
            attempted.has(id) &&
            !sent.has(id) &&
            options.body.name === nameOf(id) &&
            (operations[id] === 'CREATE'
              ? post &&
                target === parent + '/functions' &&
                equal(options.queryParams, { functionId: id })
              : options.method === 'PATCH' && target === nameOf(id));
          const put =
            options.method === 'PUT' &&
            upload &&
            this.opts.urlPrefix === upload.origin &&
            path === upload.pathname &&
            String(options.queryParams) === upload.searchParams.toString();
          check(
            functionWrite ||
              put ||
              (api('cloudscheduler', 'v1') && !initial) ||
              (post &&
                ((api('cloudfunctions', 'v2') &&
                  !source &&
                  target === parent + '/functions:generateUploadUrl') ||
                  (api('cloudresourcemanager', 'v1') &&
                    [
                      `projects/${project}:testIamPermissions`,
                      `projects/${project}:getIamPolicy`,
                    ].includes(target)) ||
                  (api('iam', 'v1') &&
                    target ===
                      `projects/${project}/serviceAccounts/${project}@appspot.gserviceaccount.com:testIamPermissions`))),
            'unapproved infrastructure write ' + host
          );
          if (functionWrite) sent.add(id);
          if (put) upload = undefined;
          if (host === 'cloudscheduler.googleapis.com') {
            check(!initial, 'initial Scheduler write must use the OIDC transition');
            const id = ids.find(
              (key) =>
                options.body?.name === parent + '/jobs/firebase-schedule-' + key + '-' + region
            );
            check(
              attempted.has(id) &&
                target === (operations[id] === 'CREATE' ? parent + '/jobs' : jobOf(id)) &&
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
      if (initial || transition) {
        const prompts = require('firebase-tools/lib/deploy/functions/prompts');
        const failurePolicies = prompts.promptForFailurePolicies;
        prompts.promptForFailurePolicies = (options, want, have) => {
          const added = backend
            .allEndpoints(want)
            .filter(
              (e) => e.eventTrigger?.retry && !have.endpoints[e.region]?.[e.id]?.eventTrigger?.retry
            );
          const expected = (transition?.creates ?? manifest.initialCreates).filter(
            (id) => functions[id].type === 'eventarc'
          );
          check(
            equal(added.map((e) => e.id).sort(), expected.sort()) &&
              added.every(
                (e) => e.project === project && e.region === region && operations[e.id] === 'CREATE'
              ),
            'unexpected retry policy'
          );
          // Acknowledge only the manifest's new retry triggers, never force the release.
          return failurePolicies({ ...options, force: true }, want, have);
        };
      }
      const { Fabricator } = require('firebase-tools/lib/deploy/functions/release/fabricator');
      const inBatch = createBatches({ total: required.length, pause, log: console.log });
      for (const method of ['createEndpoint', 'updateEndpoint']) {
        const original = Fabricator.prototype[method];
        check(typeof original === 'function', 'Firebase release hooks have changed');
        Fabricator.prototype[method] = function (...args) {
          return inBatch(() => original.apply(this, args));
        };
      }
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
        upload = new URL(result.uploadUrl);
        source = structuredClone(result.storageSource);
        check(
          source?.object &&
            upload.origin === 'https://storage.googleapis.com' &&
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
      scheduler.createOrReplaceJob = (cliJob) => {
        const id = ids.find(
          (key) => cliJob.name === `${parent}/jobs/firebase-schedule-${key}-${region}`
        );
        check(attempted.has(id), 'unapproved Scheduler change');
        const job = normalizeTransitionJob(cliJob, id, transition, operations);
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
        [
          'setInvokerCreate',
          transition ? 'scheduler' : 'http',
          transition ? [runtime] : ['public'],
        ],
        ['setInvokerUpdate', 'scheduler', [runtime]],
      ]) {
        if (!initial && !transition && method === 'setInvokerCreate') continue;
        const original = run[method];
        run[method] = async (target, service, invoker) => {
          const id = ids.find(
            (key) =>
              service === serviceOf(key) ||
              service === serviceOf(key).replace('projects/' + project, 'projects/' + number)
          );
          if (!initial && !transition && functions[id]?.type !== 'scheduler') {
            return original(target, service, invoker);
          }
          check(
            target === project &&
              functions[id]?.type === type &&
              attempted.has(id) &&
              operations[id] === (method === 'setInvokerCreate' ? 'CREATE' : 'PATCH') &&
              equal(invoker, members) &&
              !cliInvokers.has(id),
            'unapproved CLI invoker operation ' + service
          );
          if (!initial && !transition) {
            const { run: state, policy } = await inspect(serviceOf(id));
            verifyInvoker(state, policy, runtimeMember, true, check);
          }
          cliInvokers.add(id);
        };
      }
      // Adds one member to the freshly read policy of one service and reads it back.
      const grantInvoker = (delta) =>
        addInvoker(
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
      finishTransition = async () => {
        check(
          transition.creates.every(
            (id) => attempted.has(id) && (functions[id].type !== 'scheduler' || cliInvokers.has(id))
          ),
          'incomplete managed CLI operations'
        );
        for (const id of transition.creates) await grantInvoker(transition.invokers[id]);
      };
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
          await grantInvoker(approval.invokers[id]);
        }
      };
    },
  };
}

// Firebase --only selector. A planned release deploys exactly its approved targets.
function functionsOnly(approval) {
  if (approval.scope !== 'release') return 'functions';
  const targets = approval.functionTargets;
  check(
    Array.isArray(targets) &&
      targets.length > 0 &&
      targets.every((id) => Object.hasOwn(functions, id) && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id)),
    'missing Function targets'
  );
  return targets.map((id) => 'functions:' + id).join(',');
}

module.exports = {
  makePolicy,
  checkConfig,
  checkServedMemory,
  checkJob,
  normalizeTransitionJob,
  nameOf,
  check,
  functionsOnly,
};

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
      ['full', 'functions', 'release'].includes(approval.scope) &&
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
    const policy = makePolicy(
      approval,
      async (name) => (await run.get(name)).body,
      () => {
        check(equal(readApproval(process.env), approval), 'Approval changed before Service Usage');
        validatePlan(approval);
      }
    );
    const preview = policy.preview;
    policy.preview = async (...args) => {
      check(equal(readApproval(process.env), approval), 'Approval changed before upload');
      validatePlan(approval);
      validateCheckout(approval, approval.scope, process.env);
      checkArtifact('functions', approval.sha);
      return preview(...args);
    };
    require('./stagingFunctionsDeploy.cjs').launch(functionsOnly(approval), policy);
  })().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
