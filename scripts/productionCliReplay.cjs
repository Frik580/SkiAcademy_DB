// Offline only. node scripts/productionCliReplay.cjs <retry-root> <approval-live-baseline.json>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const [root, file] = process.argv.slice(2);

// Responses modeled by this process must never be mistaken for live release evidence.
const diagnostic = console.error;
console.error = (...args) => diagnostic('[OFFLINE REPLAY]', ...args);
const rejected = [];
function reject(key) {
  rejected.push(key);
  throw Error('Unexpected offline request ' + key);
}
require('node:net').Socket.prototype.connect = () => reject('socket');
global.fetch = () => reject('fetch');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
const retry = root + '/production-retry-stable-preflight/';
const log = read(retry + 'firebase-debug.log').split(/\r?\n/);
const transport = read(retry + 'firebase-api-transport.jsonl')
  .trim()
  .split(/\r?\n/)
  .map(JSON.parse);
const verdict = JSON.parse(read(root + '/functions-discovery-verified/discovery-verdict.json'));
const { sha } = verdict;
const { baseline } = JSON.parse(read(file));
const preflight = JSON.parse(read(root + '/preflight-api-system-default.json'));
assert.equal(preflight.sha, sha);
assert(verdict.runs.every((run) => run.functions === 67 && run.manifestMatch && run.http === 200));
assert(preflight.outcomes.filter((o) => o.wireFailures === 0).length >= 2);
assert.equal(verdict.firebaseCli, '15.34.1');
assert.equal(require('firebase-tools/package.json').version, verdict.firebaseCli);
const yaml = JSON.parse(
  log.find((l) => l.includes('Got response from /__/functions.yaml ')).split('yaml ')[1]
);
const recorded = new Map();
for (const line of log) {
  const match = line.match(/<<< \[apiv2\]\[body\] (GET|POST) (https:\/\/\S+) (.*)$/);
  if (!match) continue;
  const [, method, url, data] = match;
  const key = method + ' ' + url;
  if (!recorded.has(key)) recorded.set(key, []);
  recorded.get(key).push(JSON.parse(data));
}
const manifest = require('./productionIdentity.json');
const { project, number, region, functions, initialCreates, builder, runtime } = manifest;
const { invokerPlan, serviceOf, jobOf } = require('./productionInitial.cjs');
const { makePolicy, nameOf } = require('./productionFunctions.cjs');
const { createGuard } = require('./stagingFunctionsDeploy.cjs');
const scope = require('./productionServiceIdentity.cjs');
const infra = require('../docs/operations/ca-sec-07h-infra.json');
const ids = Object.keys(functions);
assert.deepEqual(Object.keys(yaml.endpoints).sort(), [...ids].sort());
assert.equal(ids.length, 67);
assert.equal(Object.keys(baseline.functions).length, 55);
for (const id of ids) assert.equal(yaml.endpoints[id].labels.commit_sha, sha);
const parent = 'projects/' + project + '/locations/' + region;
const fleetURL =
  'https://cloudfunctions.googleapis.com/v2/projects/' + project + '/locations/-/functions';
assert.equal(recorded.get('GET ' + fleetURL).length, 2);
for (const key of recorded.keys()) {
  const [method, url] = key.split(' ');
  const { hostname, pathname } = new URL(url);
  assert(
    transport.some(
      (t) => t.method === method && t.host === hostname && t.path === pathname && t.http === 200
    ),
    key
  );
}
for (const t of transport) assert(!t.path.includes('generateServiceIdentity'));
const used = new Set();
const existing = new Map(recorded.get('GET ' + fleetURL)[0].functions.map((f) => [f.name, f]));
const writes = new Map(),
  polls = new Map(),
  reads = new Map(),
  policies = new Map();
const jobs = new Map();
for (const [id, base] of Object.entries(baseline.jobs)) {
  const job = infra.jobs.jobs.find((j) => j.name === jobOf(id));
  assert.equal(job.httpTarget.uri, base.audience);
  // Contract fields omitted from the historical reduced job snapshot.
  jobs.set(job.name, {
    ...job,
    userUpdateTime: base.userUpdateTime,
    attemptDeadline: '180s',
    httpTarget: {
      ...job.httpTarget,
      httpMethod: 'POST',
      oidcToken: { ...job.httpTarget.oidcToken, audience: base.audience },
    },
  });
}
for (const event of Object.values(baseline.events))
  assert(infra.event.triggers.some((t) => t.name === event.name && t.uid === event.uid));
const operations = Object.fromEntries(
  ids.map((id) => [id, initialCreates.includes(id) ? 'CREATE' : 'PATCH'])
);
const policy = makePolicy(
  {
    mode: 'initial',
    project,
    sha,
    scope: 'full',
    phases: ['functions', 'firestore', 'storage', 'hosting'],
    projectNumber: number,
    baseline: { ...baseline, serviceAgentUniqueIds: {} },
    serviceIdentityWithoutHistoricalUniqueId: ['pubsub', 'eventarc'].map(
      (s) => 'service-' + number + '@gcp-sa-' + s + '.iam.gserviceaccount.com'
    ),
    operations,
    invokers: invokerPlan(),
    serviceIdentityOperations: scope.operations,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  },
  (name) => get('run', 'v2', name),
  undefined,
  { pause: async () => {} }
);
const cli = (p) => require('firebase-tools/lib/' + p);
const fn = (p) => cli('deploy/functions/' + p);
const { Client } = cli('apiv2');

const get = async (service, apiVersion, name) =>
  (await new Client({ urlPrefix: 'https://' + service + '.googleapis.com', apiVersion }).get(name))
    .body;
const trace = [];
const uploadUrl = 'https://storage.googleapis.com/offline.zip?GoogleAccessId=offline';
const storageSource = { bucket: 'gcf-v2-sources-' + number + '-' + region, object: 'offline.zip' };
const mockAgents = ['pubsub', 'eventarc'].map((s, i) => ({
  email: 'service-' + number + '@gcp-sa-' + s + '.iam.gserviceaccount.com',
  uniqueId: String(i + 1),
}));
const crm = 'https://cloudresourcemanager.googleapis.com/v1/projects/';
const gcf = 'https://cloudfunctions.googleapis.com/v2/';
const run = 'https://run.googleapis.com/v2/';
const build = 'https://cloudbuild.googleapis.com/v1/';
const scheduler = 'https://cloudscheduler.googleapis.com/v1/';
function respond(method, url, body, query) {
  const key = method + ' ' + url;
  if (method === 'GET' && reads.has(url)) return reads.get(url);
  if (method === 'GET' && polls.has(url)) return polls.get(url);
  const saved = recorded.get(key);
  if (saved && (method === 'GET' || JSON.stringify(body) === JSON.stringify(saved[0]))) {
    used.add(key);
    return saved.length > 1 ? saved.shift() : saved[0];
  }
  // Only modeled responses below this point. Never contact a live service.
  for (const api of [
    'cloudresourcemanager',
    'cloudfunctions',
    'runtimeconfig',
    'cloudbuild',
    'artifactregistry',
    'firebaseextensions',
    'secretmanager',
    'cloudscheduler',
    'eventarc',
    'run',
    'pubsub',
    'storage',
    'firestore',
  ]) {
    if (
      [number, project].some(
        (p) =>
          key ===
          'GET https://serviceusage.googleapis.com/v1/projects/' +
            p +
            '/services/' +
            api +
            '.googleapis.com'
      )
    )
      return { name: url.split('/v1/')[1], state: 'ENABLED' };
  }
  if (key === 'POST ' + crm + project + ':getIamPolicy')
    return { ...infra.iam, etag: baseline.projectIamEtag };
  if (
    key === 'POST ' + crm + project + ':testIamPermissions' &&
    body.permissions.join() === 'cloudfunctions.functions.setIamPolicy'
  )
    return body;
  if (
    [number, project].some(
      (p) =>
        key ===
        'GET https://secretmanager.googleapis.com/v1/projects/' +
          p +
          '/secrets/' +
          manifest.secret.secret +
          ':getIamPolicy'
    )
  )
    return {
      etag: baseline.iamPolicyEtags.secret,
      bindings: [
        { role: 'roles/secretmanager.secretAccessor', members: ['serviceAccount:' + runtime] },
      ],
    };
  if (
    key ===
    'GET https://artifactregistry.googleapis.com/v1/' + parent + '/repositories/gcf-artifacts'
  )
    return infra.repos.repositories.find((r) => r.name === parent + '/repositories/gcf-artifacts');
  for (const [i, agent] of mockAgents.entries()) {
    if (key === scope.operations[i].replace(' /', ' https://serviceusage.googleapis.com/'))
      return {
        name: 'operations/finished.DONE_OPERATION',
        done: true,
        response: {
          '@type': 'type.googleapis.com/google.api.serviceusage.v1beta1.ServiceIdentity',
          ...agent,
        },
      };
  }
  if (key === 'POST ' + gcf + parent + '/functions:generateUploadUrl')
    return { uploadUrl, storageSource };
  if (key === 'PUT ' + uploadUrl.split('?')[0]) {
    body.resume();
    return {};
  }
  for (const id of ids) {
    const name = nameOf(id),
      service = serviceOf(id);
    if (
      operations[id] === 'CREATE'
        ? key === 'POST ' + gcf + parent + '/functions' && query.functionId === id
        : key === 'PATCH ' + gcf + name
    ) {
      assert.equal(body.name, name);
      assert(!writes.has(id));
      const revision = id.toLowerCase() + '-offline',
        ref = parent + '/builds/' + (writes.size + 1);
      const deployed = {
        ...body,
        environment: 'GEN_2',
        state: 'ACTIVE',
        url: functions[id].uri || 'https://offline.invalid/' + id,
        serviceConfig: {
          ...body.serviceConfig,
          revision,
          service,
          uri: existing.get(name)?.serviceConfig.uri,
        },
        buildConfig: { ...body.buildConfig, build: ref },
      };
      writes.set(id, deployed);
      const operation = parent + '/operations/' + id;
      polls.set(gcf + operation, { name: operation, done: true, response: deployed });
      const rev = service + '/revisions/' + revision;
      reads.set(run + service, {
        name: service,
        template: { serviceAccount: runtime },
        latestReadyRevision: rev,
        trafficStatuses: [{ percent: 100, revision: rev }],
      });
      reads.set(run + rev, {
        name: rev,
        serviceAccount: runtime,
        labels: body.labels,
        containers: [
          {
            image:
              region +
              '-docker.pkg.dev/' +
              project +
              '/gcf-artifacts/offline@sha256:' +
              'a'.repeat(64),
          },
        ],
      });
      reads.set(build + ref, { name: ref, status: 'SUCCESS', serviceAccount: builder });
      if (writes.size === 67) reads.set(fleetURL, { functions: [...writes.values()] });
      return { name: operation };
    }
    if (initialCreates.includes(id)) {
      if (key === 'GET ' + run + service + ':getIamPolicy')
        return policies.get(id) || { etag: 'offline', bindings: [] };
      if (key === 'POST ' + run + service + ':setIamPolicy') {
        assert(!policies.has(id));
        policies.set(id, body.policy);
        return body.policy;
      }
    }
    const job = jobOf(id);
    if (jobs.has(job) && url === scheduler + job) {
      if (method === 'PATCH') {
        assert.deepEqual(query, { updateMask: 'httpTarget' });
        jobs.set(job, { ...jobs.get(job), ...body });
      } else assert.equal(method, 'GET');
      return jobs.get(job);
    }
  }
  return reject(key);
}
Client.prototype.addAuthHeader = async (options) => options;
Client.prototype.doRequest = async function (options) {
  const url = this.requestURL({ ...options, path: '/' + options.path.replace(/^\//, '') });
  const { method, body, queryParams } = options;
  trace.push(method + ' ' + url);
  const result = respond(method, url, body, queryParams);
  return { status: 200, body: structuredClone(result), response: { headers: new Headers() } };
};
const prepareModule = fn('prepare');
const { Fabricator } = fn('release/fabricator');
const api = cli('gcp/cloudfunctionsv2');
const { configstore } = cli('configstore');
const cache = new Map();
configstore.get = (k) => cache.get(k);
configstore.set = (k, v) => cache.set(k, v);
fn('runtimes').getRuntimeDelegate = async () => ({
  language: 'nodejs',
  runtime: manifest.node,
  validate: async () => {},
  build: async () => {},
  discoverBuild: async () =>
    fn('runtimes/discovery').yamlToBuild(yaml, project, region, manifest.node),
});
fn('prepareFunctionsUpload').prepareFunctionsUpload = async () => ({
  pathToSource: 'offline.zip',
  hash: 'offline',
});
fn('deploy').createReadStream = () => Readable.from([]);
cli('requireAuth').requireAuth = async () => 'offline';

policy.install();
const guarded = Client.prototype.request;
Client.prototype.request = function (options) {
  try {
    return guarded.call(this, options);
  } catch (error) {
    rejected.push(options.method + ' ' + options.path);
    throw error;
  }
};
createGuard(policy).installGuard({
  Fabricator,
  prepareModule,
  gcf: api,
  pause: async () => {},
  listFunctions: () => api.listAllFunctions(project),
  readBuild: (name) => get('cloudbuild', 'v1', name),
  readRun: (name) => get('run', 'v2', name),
});
async function replay() {
  const context = { projectId: project },
    payload = {};
  const options = {
    projectId: project,
    project,
    only: 'functions',
    nonInteractive: true,
    config: {
      src: require('../firebase.json'),
      projectDir: process.cwd(),
      path: (p) => path.resolve(p),
    },
  };
  await cli('requirePermissions').requirePermissions(
    options,
    cli('deploy').TARGET_PERMISSIONS.functions
  );
  await fn('checkIam').checkServiceAccountIam(project);
  await prepareModule.prepare(context, options, payload);
  await fn('deploy').deploy(context, options, payload);
  await fn('release').release(context, options, payload);
  assert.deepEqual(rejected, []);
  assert.deepEqual(used, new Set(recorded.keys()));
  assert.equal(polls.size, 67);
  for (const agent of mockAgents)
    assert(!trace.some((x) => x.includes('/serviceAccounts/' + agent.email)));
  assert.equal(trace.filter((x) => x.includes(':generateServiceIdentity')).length, 2);
  assert.equal(trace.filter((x) => x.includes(':setIamPolicy')).length, 12);
  assert.equal(trace.filter((x) => x.startsWith('PUT ')).length, 1);
  assert.equal(writes.size, 67);
  assert.equal(policies.size, 12);
  assert.equal(trace.filter((x) => x.startsWith('PATCH ' + scheduler)).length, 7);
  assert.equal(trace.filter((x) => x.startsWith('PATCH ' + gcf)).length, 55);
  assert.equal(trace.filter((x) => x === 'POST ' + gcf + parent + '/functions').length, 12);
  assert.equal(trace.filter((x) => x.startsWith('DELETE ')).length, 0);
  console.log(
    'Offline replay PASS',
    trace.length,
    'requests',
    transport.length,
    'historical transport entries'
  );
}
replay().catch((e) => {
  console.error(
    rejected.filter((s) => !s.startsWith('socket')).slice(-4),
    rejected[0],
    trace.slice(-2),
    e.stack,
    e.original?.message,
    e.children?.[0]?.message
  );
  process.exitCode = 1;
});
