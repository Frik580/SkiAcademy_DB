// An approved addition to the Production fleet. An ordinary release never creates a Function:
// only `--transition <id>` may create exactly the pinned ones, and nothing else in that release.
//
// None is pending: ca-perf-02 (67 -> 69) was completed on 22.12.2026. Until the next one is pinned
// here by its own reviewed change, no release can create a Function and a missing one is drift.
// A transition is a frozen object:
//   id                 the --transition argument and part of the typed phrase
//   creates            the exact private Functions (scheduler or eventarc) it adds
//   publicationSwitch  Firestore document that must hold enabled=false before they exist
//   schedulerTargets   created jobs moved from the Firebase CLI URL (cloudfunctions.net) to the
//                      manifest URL (run.app) before the ordinary job check
const { isDeepStrictEqual: equal } = require('node:util');
const { functions, project } = require('./productionIdentity.json');
const { runtimeMember, serviceOf } = require('./productionInitial.cjs');

const pending = null;

// The opposite: Functions already removed from the manifest and still to be deleted in Production
// by `deploy:functions:prod:retire -- --transition <id>`, the only command that deletes one.
// None is pending: ca-arch-01 (69 -> 67) was completed on 26.12.2026. Until the next one is pinned
// here by its own reviewed change, nothing can delete a Function. A retirement is a frozen object:
//   id       the --transition argument and part of the typed phrase
//   deletes  the exact callable Functions; none of them has a job or a trigger
//   sha      the reviewed commit all of them must run
const retiring = null;

// A runtime option that differs between the manifest and Production until the next release of its
// Function. The live gate judges Production by the manifest of the candidate, so without a pin
// every release of Functions would stop before its first write.
// None is pending: the memory of chatMessagesStream (256Mi -> 512Mi) was released on 29.12.2026.
// Until the next one is pinned here by its own reviewed change, a live runtime option that differs
// from the manifest is drift and stops every release that writes Functions. A release of Hosting,
// Rules or indexes alone checks only the memory in Cloud Run of the services the gate reads anyway:
// this one, the schedulers, the triggers and the others of initialCreates.
// A pin is a frozen object:
//   function  the only Function it covers
//   option    the only runtime option it covers
//   from      the old value, accepted only while the release has not written the Function
//   to        the value of the manifest; a written Function must have it
// Set back to null, by its own reviewed change, after that release.
const resizing = null;

const profileOf = (manifest, id) => manifest.profiles?.[manifest.functions?.[id]?.profile];

// The old value of the pinned option on a Function this release has not written.
const isOldValue = (id, option, actual, expected, pin = module.exports.resizing) =>
  id === pin?.function && option === pin.option && actual === pin.from && expected === pin.to;

// The pinned option is the only difference between the two runtime profiles.
const isPinnedResize = (id, before, after, pin = module.exports.resizing) =>
  id === pin?.function &&
  before?.[pin.option] === pin.from &&
  equal({ ...before, [pin.option]: pin.to }, after);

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
function missingCreates(liveIds, check, transition = module.exports.pending) {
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

// Retired Functions Production still has: all of them or none, like missingCreates.
function remainingDeletes(liveIds, check, transition = module.exports.retiring) {
  if (!transition) return [];
  const left = transition.deletes.filter((id) => liveIds.includes(id));
  check(
    left.length === 0 || left.length === transition.deletes.length,
    'interrupted deletion ' +
      transition.id +
      ': still present ' +
      left.join(', ') +
      '; repeat npm run deploy:functions:prod:retire -- --transition ' +
      transition.id
  );
  return left;
}

// The owner turns publication off before the Functions exist; an absent document is not enough.
async function requirePublicationOff(get, check, transition = module.exports.pending) {
  const path = transition.publicationSwitch;
  const doc = await get(
    'firestore',
    'v1/projects/' + project + '/databases/(default)/documents/' + path + '?mask.fieldPaths=enabled'
  );
  check(doc?.fields?.enabled?.booleanValue === false, 'publication is not switched off: ' + path);
  return path + ' enabled=false';
}

function validateTransition(a, check, transition = module.exports.pending) {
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
  retiring,
  resizing,
  profileOf,
  isOldValue,
  isPinnedResize,
  phraseOf,
  approvalOf,
  missingCreates,
  remainingDeletes,
  requirePublicationOff,
  validateTransition,
};
