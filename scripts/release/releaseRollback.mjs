// CA-OPS-01: managed rollback of a journaled release. Firebase offers no atomic multi-resource
// rollback, so each surface is reverted separately in the order Hosting -> Functions -> Rules
// (the client never meets a server older than itself) and every action is verified by reading
// Production back. Nothing is reported as rolled back without that readback.
import { createRequire } from 'node:module';
import { PROJECT } from './releasePlanner.mjs';

const require = createRequire(import.meta.url);
const { serviceOf } = require('../productionInitial.cjs');
const RULES = {
  firestore: 'cloud.firestore',
  storage: 'firebase.storage/ski-school-8f3ca.firebasestorage.app',
};
const LATEST = 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST';
const REVISION = 'TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION';

export function planRollback({ approval, snapshot }) {
  const actions = [];
  const kept = [];
  for (const site of approval.sites ?? []) {
    const target = approval.baseline.hosting[site];
    if (snapshot.hosting.versions[site] !== target)
      actions.push({ kind: 'hosting', site, version: target });
  }
  for (const id of approval.functionTargets ?? []) {
    if (approval.operations[id] === 'CREATE') {
      kept.push('new Function ' + id + ' (removal needs a separately approved procedure)');
      continue;
    }
    const target = approval.baseline.functions[id];
    const live = snapshot.functions[id];
    if (live && live.revision !== target.revision)
      actions.push({ kind: 'function', id, service: serviceOf(id), revision: target.revision });
  }
  for (const key of ['firestore', 'storage'])
    if (
      (approval.phases ?? []).includes(key) &&
      snapshot.rules[key].ruleset !== approval.baseline.rules[key]
    )
      actions.push({ kind: 'rules', key, ruleset: approval.baseline.rules[key] });
  for (const index of approval.indexDelta ?? [])
    kept.push('index ' + index.collectionGroup + ' (additive)');
  const order = { hosting: 0, function: 1, rules: 2 };
  actions.sort((a, b) => order[a.kind] - order[b.kind]);
  return { actions, kept };
}

export function planPinRelease(snapshot) {
  return Object.entries(snapshot.functions)
    .filter(([, live]) => live.allTrafficOnLatestRevision === false)
    .map(([id]) => ({ kind: 'unpin', id, service: serviceOf(id) }));
}

const trafficTo = (revision) =>
  revision ? [{ type: REVISION, revision, percent: 100 }] : [{ type: LATEST, percent: 100 }];

export async function executeRollback({ actions, writer, reader, spawn, env, log = console.log }) {
  const done = [];
  for (const action of actions) {
    log('Rollback ' + describe(action));
    if (action.kind === 'hosting') {
      const result = spawn(
        `firebase hosting:clone ${action.site}:@${action.version} ${action.site}:live --project ${PROJECT}`,
        env
      );
      if (result.status !== 0)
        throw Object.assign(new Error('Hosting rollback failed ' + action.site), { done });
    } else if (action.kind === 'function' || action.kind === 'unpin') {
      // Run v2 UpdateService replaces the whole Service: send the current resource with its
      // etag and change only traffic.
      const current = await reader.get('run', 'v2/' + action.service);
      if (current?.name !== action.service || !current.etag || !current.template)
        throw Object.assign(new Error('unreadable Cloud Run service ' + action.service), { done });
      await writer.patch('run', 'v2/' + action.service, {
        ...current,
        traffic: trafficTo(action.revision),
      });
    } else if (action.kind === 'rules') {
      const name = 'projects/' + PROJECT + '/releases/' + RULES[action.key];
      await writer.patch('firebaserules', 'v1/' + name, {
        release: { name, rulesetName: action.ruleset },
      });
    }
    done.push(action);
  }
  return done;
}

// Reads Production back. Returns the actions that are not (yet) in effect.
export async function verifyRollback({ actions, reader, snapshot }) {
  const pending = [];
  for (const action of actions) {
    if (action.kind === 'hosting' && snapshot.hosting.versions[action.site] !== action.version)
      pending.push(action);
    if (action.kind === 'rules' && snapshot.rules[action.key].ruleset !== action.ruleset)
      pending.push(action);
    if (action.kind === 'function' || action.kind === 'unpin') {
      const run = await reader.get('run', 'v2/' + action.service);
      const serving = (run.trafficStatuses ?? []).filter((t) => t.percent > 0);
      const ok = action.revision
        ? serving.length === 1 &&
          serving[0].percent === 100 &&
          serving[0].revision?.split('/').at(-1) === action.revision
        : (run.traffic ?? []).length === 1 &&
          run.traffic[0].type === LATEST &&
          run.traffic[0].percent === 100;
      if (!ok || run.reconciling) pending.push(action);
    }
  }
  return pending;
}

export function describe(action) {
  if (action.kind === 'hosting') return 'Hosting ' + action.site + ' -> version ' + action.version;
  if (action.kind === 'function') return 'Function ' + action.id + ' -> 100% ' + action.revision;
  if (action.kind === 'unpin') return 'Function ' + action.id + ' -> latest revision (release pin)';
  return action.key + ' rules -> ' + action.ruleset;
}
