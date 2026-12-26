// CA-ARCH-01: deletion of the Functions pinned in productionTransition.cjs (`retiring`).
// The release runner never deletes a Function. This separate command deletes exactly the pinned
// ones, only while the rest of the fleet equals the manifest, and proves by reading Production
// back that nothing else changed. A repeated run finishes an interrupted deletion.
import { PROJECT } from './releasePlanner.mjs';

const prefix = 'projects/' + PROJECT;
const location = prefix + '/locations/us-central1';
const POLL_MS = 5000;
const OPERATION_TIMEOUT_MS = 10 * 60000;
const last = (name) => name.split('/').at(-1);

// Everything a deletion could touch: Functions, their Cloud Run services, jobs and triggers.
export async function readFleet({ get }) {
  const [inventory, services, jobs, triggers] = await Promise.all([
    get('cloudfunctions', 'v2/' + prefix + '/locations/-/functions?pageSize=100'),
    get('run', 'v2/' + location + '/services?pageSize=100'),
    get('cloudscheduler', 'v1/' + location + '/jobs?pageSize=100'),
    get('eventarc', 'v1/' + prefix + '/locations/-/triggers?pageSize=100'),
  ]);
  return {
    // Sorted, like the rest: two reads are compared as text and the API promises no order.
    functions: Object.fromEntries(
      (inventory.functions ?? [])
        .map((fn) => [
          last(fn.name),
          {
            name: fn.name,
            state: fn.state,
            revision: fn.serviceConfig?.revision ?? null,
            sha: fn.labels?.commit_sha ?? null,
            dirty: fn.labels?.commit_dirty !== 'false',
          },
        ])
        .sort(([a], [b]) => (a < b ? -1 : 1))
    ),
    services: (services.services ?? []).map((s) => last(s.name)).sort(),
    jobs: (jobs.jobs ?? []).map((j) => j.name).sort(),
    triggers: (triggers.triggers ?? []).map((t) => t.name).sort(),
  };
}

export function planRetirement({ fleet, manifest, retiring }) {
  const problems = [];
  const ids = Object.keys(manifest.functions);
  const of = (type) => ids.filter((id) => manifest.functions[id].type === type).length;
  const targets = retiring.deletes.filter((id) => fleet.functions[id]);
  for (const id of retiring.deletes)
    if (ids.includes(id)) problems.push(id + ': still in productionIdentity.json');
  for (const id of ids) {
    const live = fleet.functions[id];
    if (!live) problems.push(id + ': missing in Production');
    else if (live.state !== 'ACTIVE') problems.push(id + ': ' + live.state);
  }
  for (const id of Object.keys(fleet.functions))
    if (!ids.includes(id) && !retiring.deletes.includes(id))
      problems.push(id + ': unknown Function in Production');
  for (const id of targets) {
    const live = fleet.functions[id];
    if (live.name !== location + '/functions/' + id)
      problems.push(id + ': unexpected ' + live.name);
    if (live.state !== 'ACTIVE') problems.push(id + ': ' + live.state);
    if (live.sha !== retiring.sha || live.dirty)
      problems.push(id + ': runs ' + live.sha + ', approved ' + retiring.sha);
  }
  if (fleet.jobs.length !== of('scheduler')) problems.push('Scheduler jobs: ' + fleet.jobs.length);
  if (fleet.triggers.length !== of('eventarc'))
    problems.push('Eventarc triggers: ' + fleet.triggers.length);
  return { targets, problems };
}

export const phraseOf = (retiring) =>
  'DELETE ' + retiring.deletes.length + ' FUNCTIONS ' + retiring.id;

export async function executeRetirement({ targets, writer, reader, sleep, now, log }) {
  for (const id of targets) {
    log('Deleting ' + id);
    const { name } = await writer.delete('cloudfunctions', 'v2/' + location + '/functions/' + id);
    if (!name?.startsWith(location + '/operations/'))
      throw new Error('no deletion operation for ' + id);
    const deadline = now() + OPERATION_TIMEOUT_MS;
    for (;;) {
      const operation = await reader.get('cloudfunctions', 'v2/' + name);
      if (operation.error)
        throw new Error('deletion of ' + id + ' failed: ' + operation.error.message);
      if (operation.done) break;
      if (now() >= deadline) throw new Error('deletion of ' + id + ' is still running: ' + name);
      await sleep(POLL_MS);
    }
  }
}

// What Production still differs in from "the fleet before, without the deleted Functions".
export function verifyRetirement({ before, after, retiring }) {
  const problems = [];
  const gone = new Set(retiring.deletes);
  for (const id of gone) {
    if (after.functions[id]) problems.push(id + ': Function still exists');
    if (after.services.includes(id.toLowerCase()))
      problems.push(id + ': Cloud Run service still exists');
  }
  for (const id of new Set([...Object.keys(before.functions), ...Object.keys(after.functions)])) {
    if (gone.has(id)) continue;
    const [a, b] = [before.functions[id], after.functions[id]];
    if (!a || !b || a.revision !== b.revision || a.sha !== b.sha || b.state !== 'ACTIVE')
      problems.push(id + ': changed during the deletion');
  }
  const services = new Set([...gone].map((id) => id.toLowerCase()));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const kept = (fleet) => fleet.services.filter((name) => !services.has(name));
  if (!same(kept(before), kept(after))) problems.push('other Cloud Run services changed');
  if (!same(before.jobs, after.jobs)) problems.push('Scheduler jobs changed');
  if (!same(before.triggers, after.triggers)) problems.push('Eventarc triggers changed');
  return problems;
}
