// CA-OPS-01: read-only observation of Production, normalized for the planner.
// Every read reuses the release reader (explicit Firebase user, retried GET evidence only).
import { createRequire } from 'node:module';
import transitions from '../productionTransition.cjs';
import { hostingVersions, ruleVersions } from '../productionRelease.mjs';
import { HOSTING_ENVIRONMENTS, parseHostingBuildInfo } from '../deploymentProvenance.mjs';
import { retryAfterMs } from './releaseRetry.mjs';
import { PROJECT, SITES, collectionGroupOf, normalizeRules } from './releasePlanner.mjs';

const require = createRequire(import.meta.url);
const prefix = 'projects/' + PROJECT;
const ORIGINS = {
  [PROJECT]: HOSTING_ENVIRONMENTS.production.origin,
  carveacademy: HOSTING_ENVIRONMENTS.production.secondaryOrigin,
};
export const SMOKE_ORIGINS = [...Object.values(ORIGINS), 'https://carve.academy'];

export async function fetchBuildInfo(origin, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(origin + '/build-info.json?ca-ops-01=' + Date.now(), {
      cache: 'no-store',
      headers: { 'cache-control': 'no-cache' },
    });
    if (!response.ok) return null;
    return parseHostingBuildInfo(await response.json());
  } catch {
    return null;
  }
}

// The commit a Function really runs is on its Cloud Run revision. The labels of the Function
// itself change as soon as an update is accepted, even when Cloud Run then refuses the revision.
async function servedCommits(get, functions) {
  const queue = Object.entries(functions);
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [id, fn] = next;
      if (!fn.service || !fn.revision) {
        // No revision, no provenance: the planner deploys such a Function again.
        fn.sha = null;
        fn.dirty = true;
        continue;
      }
      const name = fn.service + '/revisions/' + fn.revision;
      const revision = await get('run', 'v2/' + name);
      if (revision.name?.split('/').at(-1) !== fn.revision)
        throw new Error('unexpected revision of ' + id);
      fn.sha = revision.labels?.commit_sha ?? null;
      fn.dirty = fn.dirty || revision.labels?.commit_dirty !== 'false';
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

export async function collectSnapshot(reader, { fetchImpl = fetch } = {}) {
  const { get } = reader;
  const inventory = await get(
    'cloudfunctions',
    'v2/' + prefix + '/locations/-/functions?pageSize=100'
  );
  const functions = {};
  for (const fn of inventory.functions ?? []) {
    const id = fn.name.split('/').at(-1);
    if (Object.hasOwn(functions, id)) throw new Error('duplicate Function ' + id);
    functions[id] = {
      name: fn.name,
      state: fn.state,
      revision: fn.serviceConfig?.revision ?? null,
      service: fn.serviceConfig?.service ?? null,
      labelSha: fn.labels?.commit_sha ?? null,
      dirty: fn.labels?.commit_dirty === 'false' ? false : true,
      allTrafficOnLatestRevision: fn.serviceConfig?.allTrafficOnLatestRevision !== false,
    };
  }
  await servedCommits(get, functions);
  const versions = await hostingVersions(get);
  const builds = {};
  for (const site of SITES) builds[site] = await fetchBuildInfo(ORIGINS[site], fetchImpl);
  const rulesets = await ruleVersions(get);
  const rules = {};
  for (const [key, ruleset] of Object.entries(rulesets)) {
    const set = await get('firebaserules', 'v1/' + ruleset);
    if (set.source?.files?.length !== 1) throw new Error('unexpected ruleset files ' + key);
    rules[key] = { ruleset, hash: normalizeRules(set.source.files[0].content) };
  }
  const listed = await get(
    'firestore',
    'v1/' + prefix + '/databases/(default)/collectionGroups/-/indexes'
  );
  const indexes = (listed.indexes ?? []).map((index) => ({
    name: index.name,
    state: index.state,
    collectionGroup: collectionGroupOf(index.name),
    queryScope: index.queryScope,
    fields: index.fields,
  }));
  const policy = await reader.projectPolicy();
  return {
    project: PROJECT,
    capturedAt: new Date().toISOString(),
    principal: reader.principal,
    functions,
    hosting: { versions, builds },
    rules,
    indexes,
    projectIamEtag: policy.etag,
  };
}

// Narrow write client for the release runner's own operations. Every path is allowlisted:
// index create/delete, Cloud Run traffic for rollback, Rules release rollback and the pinned
// Function deletion.
const WRITE_RULES = [
  [
    'POST',
    'firestore',
    /^v1\/projects\/ski-school-8f3ca\/databases\/\(default\)\/collectionGroups\/[A-Za-z0-9_]+\/indexes$/,
  ],
  [
    'DELETE',
    'firestore',
    /^v1\/projects\/ski-school-8f3ca\/databases\/\(default\)\/collectionGroups\/[A-Za-z0-9_]+\/indexes\/[A-Za-z0-9_-]+$/,
  ],
  [
    'PATCH',
    'run',
    /^v2\/projects\/ski-school-8f3ca\/locations\/us-central1\/services\/[a-z0-9-]+$/,
  ],
  [
    'PATCH',
    'firebaserules',
    /^v1\/projects\/ski-school-8f3ca\/releases\/(cloud\.firestore|firebase\.storage\/ski-school-8f3ca\.firebasestorage\.app)$/,
  ],
  [
    'DELETE',
    'cloudfunctions',
    {
      test: (path) =>
        (transitions.retiring?.deletes ?? []).some(
          (id) => path === 'v2/' + prefix + '/locations/us-central1/functions/' + id
        ),
    },
  ],
  ['POST', 'logging', /^v2\/entries:list$/],
];
export function assertAllowedWrite(method, service, path) {
  if (!WRITE_RULES.some(([m, s, pattern]) => m === method && s === service && pattern.test(path)))
    throw new Error(
      'CA-OPS-01: unapproved Production request ' + method + ' ' + service + ' ' + path
    );
}
// Log reads are charged to the Production project. Without this header they count against the
// quota of the Firebase CLI project, 60 reads per minute shared by all of its users. The header
// needs no new grant; an account without the right to use the quota gets 403 and no fallback.
export const LOGGING_REQUEST = {
  headers: { 'x-goog-user-project': PROJECT },
  ignoreQuotaProject: true,
  resolveOnHTTPError: true,
  timeout: 60000,
};
export function productionWriter({
  createClient = (options) => new (require('firebase-tools/lib/apiv2').Client)(options),
} = {}) {
  const call = async (method, service, path, body, queryParams) => {
    assertAllowedWrite(method, service, path);
    const client = createClient({
      urlPrefix: 'https://' + service + '.googleapis.com',
      auth: true,
    });
    const request = { method, path: '/' + path, body, queryParams };
    if (service !== 'logging') return (await client.request(request)).body;
    const result = await client.request({
      ...request,
      ...LOGGING_REQUEST,
      headers: { ...LOGGING_REQUEST.headers },
    });
    if (result.status >= 400) {
      const error = result.body?.error;
      throw Object.assign(new Error('Cloud Logging HTTP ' + result.status), {
        apiStatus: result.status,
        apiReason: error?.status,
        retryAfterMs: retryAfterMs(result.response?.headers?.get('retry-after'), error?.details),
      });
    }
    return result.body;
  };
  return {
    post: (service, path, body) => call('POST', service, path, body),
    patch: (service, path, body, queryParams) => call('PATCH', service, path, body, queryParams),
    delete: (service, path) => call('DELETE', service, path),
  };
}
