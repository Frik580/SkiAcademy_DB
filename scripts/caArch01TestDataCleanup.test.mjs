import assert from 'node:assert/strict';
import test from 'node:test';
import cleanup from './caArch01TestDataCleanup.cjs';

const { EXPECTED, classify, compareLive } = cleanup;
const hex = (value) => value.repeat(64).slice(0, 64);
export const PARENT = 'ParentAccount000000000000001';
export const COACH = 'CoachAccount0000000000000002';
export const SESSION = 'test_00000000000000000000000000000001';
const OLD_SESSION = 'test_00000000000000000000000000000002';
export const PEOPLE = ['a1', 'a2', 'a3', 'a4'].map(hex);
const COURSES = ['c1', 'c2'].map(hex);

/** Synthetic copy of the accepted audit: 56 TEST documents next to LIVE ones. */
export function fixture() {
  const scoped = { dataScope: 'test', testSessionId: SESSION };
  const docs = {
    [`test_actors/${PARENT}`]: { accountId: PARENT, dataScope: 'test' },
    [`test_actors/${COACH}`]: { accountId: COACH, dataScope: 'test' },
    [`users/${PARENT}`]: { accountId: PARENT, role: 'user', dataScope: 'test' },
    [`users/${COACH}`]: { accountId: COACH, role: 'user', dataScope: 'test' },
    [`users/${PARENT}/wallet/state`]: { ...scoped, balance: 1000000 },
    [`users/${PARENT}/wallet/starter_credit_grant`]: { status: 'granted' },
    [`monetary_events/${hex('e1')}`]: { ...scoped, walletAccountId: PARENT },
    [`instructors/ins_${COACH}`]: { ...scoped, linkedAccountId: COACH },
    [`test_actor_assignments/${PARENT}`]: { activeTestSessionId: SESSION },
    [`test_actor_assignments/${COACH}`]: { activeTestSessionId: SESSION },
    [`test_sessions/${SESSION}`]: { testSessionId: SESSION, createdByAccountId: 'LiveAdmin' },
    [`test_sessions/${SESSION}/membership/${PARENT}`]: { testSessionId: SESSION },
    [`test_sessions/${SESSION}/membership/${COACH}`]: { testSessionId: SESSION },
    'test_session_active_slots/v1': { testSessionId: SESSION },
    [`test_session_deletions/${OLD_SESSION}`]: { testSessionId: OLD_SESSION },
    [`test_session_lifecycle_idempotency/${hex('d1')}`]: { testSessionId: SESSION },
    [`test_session_lifecycle_idempotency/${hex('d2')}`]: { testSessionId: OLD_SESSION },
  };
  for (let i = 0; i < 7; i += 1)
    docs[`test_sessions/${i < 4 ? SESSION : OLD_SESSION}/maintenance_manifests/m${i}`] = { i };
  PEOPLE.forEach((id, i) => {
    const link = { participantId: id, accountId: i < 3 ? PARENT : COACH };
    docs[`participants/${id}`] = { ...scoped, participantId: id };
    docs[`participant_management/${hex(`b${i}`)}`] = link;
    docs[`participant_management_active_owner/${id}`] = link;
  });
  COURSES.forEach((id, i) => {
    docs[`courses/${id}`] = { ...scoped, sourceCourseId: 'course_live' };
    docs[`course_catalog_content/${id}`] = scoped;
    for (let day = 0; day < 5; day += 1) docs[`courses/${id}/days/${hex(`${i}${day}`)}`] = scoped;
  });
  for (const i of [1, 2]) {
    const link = { participantId: PEOPLE[2], instructorId: `ins_live_${i}` };
    docs[`instructor_relationships/r${i}`] = { ...link, status: 'revoked' };
    docs[`participant_blocks/b${i}`] = { ...link, status: 'removed' };
    docs[`admin_maintenance_events/op${i}`] = { testSessionId: OLD_SESSION };
  }
  for (const i of [1, 2, 3]) {
    docs[`activity_logs/log${i}`] = { dataScope: 'live', actor: { accountId: PARENT } };
    docs[`command_idempotency/key${i}`] = { actorScope: `actor-scope:v1\u001f${PARENT}` };
  }
  return Object.assign(docs, {
    'users/LiveAdmin': { role: 'admin', dataScope: 'live' },
    'courses/course_live': { dataScope: 'live', title: 'LIVE' },
    'participants/live': { dataScope: 'live' },
    'participant_management/live': { participantId: 'live', accountId: 'LiveAdmin' },
    'settings/legacy': { value: 1 },
    'client_read_runtime/live/collections/courses': { revision: '1' },
  });
}
const run = (docs) => classify(Object.entries(docs).map(([path, data]) => ({ path, data })));
const counts = (groups) =>
  Object.fromEntries(Object.entries(groups).map(([key, paths]) => [key, paths.length]));

test('the accepted audit splits into 54 deletions and 8 retained records', () => {
  const { groups, retained, blockers } = run(fixture());
  assert.deepEqual(blockers, []);
  assert.deepEqual(counts(groups), EXPECTED.documents);
  assert.equal(Object.values(groups).flat().length, 54);
  assert.deepEqual(counts(retained), EXPECTED.retained);
});

test('any unexpected TEST record or LIVE link is a blocker', () => {
  const cases = {
    'bookings/x': { dataScope: 'test', testSessionId: SESSION },
    'bookings/y': { dataScope: 'live', participantIds: [PEOPLE[0]] },
    'courses/course_live': { dataScope: 'live', testSessionId: SESSION },
    'instructor_relationships/r1': { participantId: PEOPLE[2], status: 'active' },
    'participant_blocks/b1': { participantId: PEOPLE[2], status: 'active' },
    'participant_management/live': { participantId: PEOPLE[0], accountId: 'LiveAdmin' },
    [`users/${PARENT}/notes/n`]: { text: 'x' },
    [`users/${PARENT}`]: { role: 'admin', dataScope: 'test' },
    'settings/legacy': { owner: { [COACH]: true } },
  };
  for (const [path, data] of Object.entries(cases))
    assert.equal(run({ ...fixture(), [path]: data }).blockers.length, 1, path);
});

test('LIVE comparison separates service records from anything that needs review', () => {
  const before = {
    documents: { 'users/a': '1', 'courses/b': '1', 'security_request_limits/c': '1' },
    files: { f: '1' },
    accounts: { a: '1' },
  };
  const after = {
    documents: { 'users/a': '2', 'security_request_limits/c': '2', 'error_logs/n': '1' },
    files: {},
    accounts: { a: '1' },
  };
  assert.deepEqual(compareLive(before, after), {
    service: ['changed documents: security_request_limits/c'],
    review: [
      'changed documents: users/a',
      'missing documents: courses/b',
      'added documents: error_logs/n',
      'missing files: f',
    ],
  });
});
