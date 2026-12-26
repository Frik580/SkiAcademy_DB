const { isDeepStrictEqual: equal } = require('node:util');
const manifest = require('./productionIdentity.json');

const { project, number, region, runtime, builder, functions, initialCreates } = manifest;
const parent = `projects/${project}/locations/${region}`;
const oldRuntime = `${number}-compute@developer.gserviceaccount.com`;
const oldBuilder = `projects/${project}/serviceAccounts/${oldRuntime}`;
const ids = Object.keys(functions);
const created = new Set(initialCreates);
const invokerRole = 'roles/run.invoker';
const runtimeMember = 'serviceAccount:' + runtime;
const serviceOf = (id) => `${parent}/services/${id.toLowerCase()}`;
const jobOf = (id) => `${parent}/jobs/firebase-schedule-${id}-${region}`;

function invokerPlan() {
  return Object.fromEntries(
    initialCreates.map((id) => [
      id,
      {
        service: serviceOf(id),
        operation: 'ADD',
        role: invokerRole,
        member: functions[id].type === 'http' ? 'allUsers' : runtimeMember,
      },
    ])
  );
}

function validateInitial(a, check) {
  const patches = ids.filter((id) => !created.has(id));
  const events = patches.filter((id) => functions[id].type === 'eventarc');
  const scheduled = patches.filter((id) => functions[id].type === 'scheduler');
  check(
    a.scope === 'full' &&
      equal(a.phases, ['functions', 'firestore', 'storage', 'hosting']) &&
      // The audited 55, plus two CA-PERF-02 Functions, minus two retired by CA-ARCH-01.
      patches.length === 55 &&
      initialCreates.length === 12 &&
      equal(
        a.operations,
        Object.fromEntries(ids.map((id) => [id, created.has(id) ? 'CREATE' : 'PATCH']))
      ) &&
      equal(a.identityMigration, { oldRuntime, oldBuilder, runtime, builder }) &&
      equal(a.invokers, invokerPlan()) &&
      typeof a.baseline.projectIamEtag === 'string' &&
      a.baseline.projectIamEtag.length > 0 &&
      equal(Object.keys(a.baseline.events ?? {}).sort(), events.sort()) &&
      equal(Object.keys(a.baseline.jobs ?? {}).sort(), scheduled.sort()),
    'unapproved initial transition scope, identities or invoker delta'
  );
  for (const id of events) {
    const e = a.baseline.events[id];
    check(
      e?.name?.startsWith(
        `projects/${project}/locations/${manifest.eventRegion}/triggers/${id.toLowerCase()}-`
      ) &&
        e.uid &&
        e.transport?.pubsub?.topic?.startsWith(`projects/${project}/topics/`) &&
        e.transport.pubsub.subscription?.startsWith(`projects/${project}/subscriptions/`),
      'missing Eventarc rollback baseline ' + id
    );
  }
  for (const id of scheduled) {
    check(
      a.baseline.jobs[id]?.userUpdateTime &&
        [undefined, functions[id].uri].includes(a.baseline.jobs[id].audience),
      'missing Scheduler rollback baseline ' + id
    );
  }
  for (const id of patches)
    check(
      Number.isFinite(Date.parse(a.baseline.functions?.[id]?.updateTime)),
      'missing Function update time ' + id
    );
}

const isPublic = (member) => member === 'allUsers' || member === 'allAuthenticatedUsers';

function policyBindings(policy) {
  return (policy.bindings ?? [])
    .map((b) => ({ ...b, members: [...b.members].sort() }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function verifyInvoker(run, policy, member, present, check) {
  check(run.invokerIamDisabled !== true && policy.etag, 'missing IAM enforcement or etag');
  const publicBindings = policyBindings(policy).filter((b) => b.members.some(isPublic));
  check(
    publicBindings.every(
      (b) =>
        member === 'allUsers' &&
        b.role === invokerRole &&
        !b.condition &&
        !b.members.includes('allAuthenticatedUsers') &&
        present
    ),
    'unexpected public IAM binding ' + run.name
  );
  const grants = policyBindings(policy).filter(
    (b) => b.role === invokerRole && b.members.includes(member)
  );
  check(
    present ? grants.some((b) => !b.condition) : grants.length === 0,
    'unexpected invoker binding ' + run.name
  );
}

async function addInvoker({ service, member }, inspect, send, check, active) {
  const { run, policy } = await inspect(service);
  verifyInvoker(run, policy, member, false, check);
  const next = structuredClone(policy);
  next.version = 3;
  next.bindings ??= [];
  const binding = next.bindings.find((b) => b.role === invokerRole && !b.condition);
  if (binding) binding.members.push(member);
  else next.bindings.push({ role: invokerRole, members: [member] });
  active();
  // Submit exactly the previously read etag. A conflict stops the release without retrying.
  await send(service, next);
  const observed = await inspect(service);
  verifyInvoker(observed.run, observed.policy, member, true, check);
  check(
    equal(policyBindings(next), policyBindings(observed.policy)) &&
      equal(next.auditConfigs ?? [], observed.policy.auditConfigs ?? []),
    'unexpected IAM delta ' + service
  );
}

module.exports = {
  invokerPlan,
  validateInitial,
  addInvoker,
  verifyInvoker,
  oldRuntime,
  oldBuilder,
  serviceOf,
  jobOf,
  runtimeMember,
};
