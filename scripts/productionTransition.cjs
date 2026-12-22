// The one approved addition to the Production fleet. An ordinary release never creates a
// Function: only `--transition <id>` may create exactly these, and nothing else in that release.
// Remove the entry (set it to null) in the first change after the transition is accepted.
const { isDeepStrictEqual: equal } = require('node:util');
const { functions, project } = require('./productionIdentity.json');
const { runtimeMember, serviceOf } = require('./productionInitial.cjs');

const pending = Object.freeze({
  id: 'ca-perf-02',
  creates: Object.freeze(['scheduledReconcilePublicHome', 'syncPublicHomeInstructorRating']),
  // The new Functions publish guest-visible data on their first run unless this is false.
  publicationSwitch: 'public_read_model_state/home',
  // The Firebase CLI targets a Scheduler job it creates at the new Function's cloudfunctions.net
  // URL; Production jobs call the run.app URL pinned in the manifest. Only these jobs, only on
  // their CREATE, are moved to the manifest URL and audience before the ordinary job check.
  schedulerTargets: Object.freeze(['scheduledReconcilePublicHome']),
});

const phraseOf = (transition) =>
  'CREATE ' + transition.creates.length + ' FUNCTIONS ' + transition.id;

// Private services only: the runtime may call them, nobody else.
const invokersOf = (transition) =>
  Object.fromEntries(
    transition.creates.map((id) => [
      id,
      {
        service: serviceOf(id),
        operation: 'ADD',
        role: 'roles/run.invoker',
        member: runtimeMember,
      },
    ])
  );

const approvalOf = (transition) => ({
  id: transition.id,
  creates: [...transition.creates],
  schedulerTargets: [...(transition.schedulerTargets ?? [])],
  invokers: invokersOf(transition),
});

// Which approved Functions Production still lacks: all of them or none. Half is an interrupted
// transition and stops every release until the created half is deleted by its own procedure.
function missingCreates(liveIds, check, transition = pending) {
  if (!transition) return [];
  const missing = transition.creates.filter((id) => !liveIds.includes(id));
  check(
    missing.length === 0 || missing.length === transition.creates.length,
    'interrupted transition ' +
      transition.id +
      ': missing ' +
      missing.join(', ') +
      '; delete the created one and repeat the transition'
  );
  return missing;
}

// The owner turns publication off before the Functions exist; an absent document is not enough.
async function requirePublicationOff(get, check, transition = pending) {
  const path = transition.publicationSwitch;
  const doc = await get(
    'firestore',
    'v1/projects/' + project + '/databases/(default)/documents/' + path + '?mask.fieldPaths=enabled'
  );
  check(doc?.fields?.enabled?.booleanValue === false, 'publication is not switched off: ' + path);
  return path + ' enabled=false';
}

function validateTransition(a, check, transition = pending) {
  check(
    transition &&
      a.mode === 'normal' &&
      a.scope === 'release' &&
      equal(a.phases, ['functions']) &&
      equal(a.transition, approvalOf(transition)) &&
      transition.creates.every((id) => functions[id] && functions[id].type !== 'http') &&
      (transition.schedulerTargets ?? []).every(
        (id) => transition.creates.includes(id) && functions[id].type === 'scheduler'
      ) &&
      equal([...a.functionTargets].sort(), [...transition.creates].sort()) &&
      Object.entries(a.operations).every(
        ([id, op]) => op === (transition.creates.includes(id) ? 'CREATE' : 'SKIP')
      ) &&
      a.confirmation?.phrases?.includes(phraseOf(transition)),
    'unapproved transition'
  );
}

module.exports = {
  pending,
  phraseOf,
  approvalOf,
  missingCreates,
  requirePublicationOff,
  validateTransition,
};
