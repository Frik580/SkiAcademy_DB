'use strict';

// CA-ARCH-01 A3: one-off removal of the TEST data left in Production.
//
//   node scripts/caArch01TestDataCleanup.cjs dry-run DIR            read only
//   node scripts/caArch01TestDataCleanup.cjs fence   DIR SHA PHRASE disables the TEST accounts
//   node scripts/caArch01TestDataCleanup.cjs apply   DIR SHA PHRASE deletes the manifest
//   node scripts/caArch01TestDataCleanup.cjs finish  DIR SHA PHRASE removes trigger residue, verifies LIVE
//
// SHA is the manifest digest the owner approved. Everything is discovered again before a
// write, and any difference from the manifest stops the run. No document content, email or
// name is stored: the manifest holds paths, versions and hashes only.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const PROJECT = 'ski-school-8f3ca';
/** An ID token lives one hour. Commands do not check revocation, so its records outlive it. */
const TOKEN_DRAIN_MS = 65 * 60_000;
const PHRASES = {
  fence: 'DISABLE 2 TEST ACCOUNTS',
  apply: 'DELETE 54 DOCUMENTS 3 FILES 2 ACCOUNTS',
  finish: 'DELETE 3 TEST SIGNALS',
};
/** Accepted audit, 25.12.2026. Any other number means the data is not what was approved. */
const EXPECTED = {
  documents: {
    course_copies: 14,
    participants_and_instructor: 5,
    wallet: 2,
    accounts: 2,
    test_actors: 2,
    session_service: 16,
    participant_management: 8,
    instructor_links: 4,
    starter_credit: 1,
  },
  files: 3,
  accounts: 2,
  retained: { admin_maintenance_events: 2, activity_logs: 3, command_idempotency: 3 },
};
const SESSION_COLLECTIONS = new Set([
  'test_actor_assignments',
  'test_sessions',
  'test_session_active_slots',
  'test_session_deletions',
  'test_session_lifecycle_idempotency',
]);
/** Collections whose deletion makes a client signal trigger write a new TEST document. */
const SIGNAL_COLLECTIONS = ['course_catalog_content', 'courses', 'instructors'];
/** Written by schedulers, limits and signals. Everything else LIVE must stay byte-identical. */
const SERVICE_PATHS = [
  /^security_request_limits\//,
  /^public_read_model_state\//,
  /^client_read_runtime\/live\//,
  /^migration_control\/guest_confirmation_reconciliation_v1$/,
];

function stable(value) {
  if (value === null || value === undefined) return value === null ? 'null' : 'undefined';
  if (typeof value !== 'object') return `${typeof value}:${JSON.stringify(value)}`;
  if (Buffer.isBuffer(value)) return `bytes:${value.toString('base64')}`;
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value.toDate === 'function') return `time:${value.seconds}.${value.nanoseconds}`;
  if (value.firestore && typeof value.path === 'string') return `ref:${value.path}`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}=${stable(value[key])}`)
    .join(',')}}`;
}
const sha256 = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : stable(value))
    .digest('hex');

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') {
    if (value.firestore && typeof value.path === 'string') out.push(value.path);
    else if (typeof value.toDate !== 'function')
      for (const key of Object.keys(value)) {
        out.push(key);
        strings(value[key], out);
      }
  }
  return out;
}

/** documents: [{ path, data }]. Decides from content; anything not recognised is a blocker. */
function classify(documents, knownIds = []) {
  const parts = (doc) => doc.path.split('/');
  const isTest = ({ data }) => data.dataScope === 'test' || data.testSessionId !== undefined;
  const pick = (collection, test) =>
    documents.filter((doc) => parts(doc).length === 2 && parts(doc)[0] === collection && test(doc));
  const idsOf = (docs) => docs.map((doc) => parts(doc)[1]);

  const accounts = new Set(idsOf(pick('test_actors', () => true)));
  const participants = new Set(idsOf(pick('participants', isTest)));
  const ids = new Set([
    ...knownIds,
    ...accounts,
    ...participants,
    ...idsOf(pick('instructors', isTest)),
    ...idsOf(pick('courses', isTest)),
    ...idsOf(pick('monetary_events', isTest)),
    ...idsOf(pick('test_session_deletions', () => true)),
    ...documents.filter((doc) => parts(doc)[0] === 'test_sessions').map((doc) => parts(doc)[1]),
  ]);

  const groups = {};
  const retained = {};
  const blockers = [];
  const add = (target, name, doc) => (target[name] ??= []).push(doc.path);

  for (const doc of documents) {
    const [collection, id, child] = parts(doc);
    const { data } = doc;
    const depth = parts(doc).length;
    const test = isTest(doc);
    const linked =
      [...ids].some((value) => doc.path.includes(value)) ||
      strings(data).some((text) => [...ids].some((value) => text.includes(value)));

    if (collection === 'admin_maintenance_events' && (test || linked)) {
      add(retained, collection, doc);
    } else if (collection === 'client_read_runtime') {
      if (id === 'test') add(retained, 'signals', doc);
      else if (linked) blockers.push(`LIVE signal refers to TEST: ${doc.path}`);
    } else if (collection === 'test_actors' && depth === 2 && test) {
      add(groups, 'test_actors', doc);
    } else if (SESSION_COLLECTIONS.has(collection)) {
      add(groups, 'session_service', doc);
    } else if (collection === 'users' && accounts.has(id)) {
      if (depth === 2 && data.dataScope === 'test' && data.role === 'user')
        add(groups, 'accounts', doc);
      else if (doc.path.endsWith('/wallet/state') && test) add(groups, 'wallet', doc);
      else if (doc.path.endsWith('/wallet/starter_credit_grant'))
        add(groups, 'starter_credit', doc);
      else blockers.push(`Unexpected document of a TEST account: ${doc.path}`);
    } else if (test) {
      const complete = data.dataScope === 'test' && typeof data.testSessionId === 'string';
      if (complete && collection === 'monetary_events' && accounts.has(data.walletAccountId))
        add(groups, 'wallet', doc);
      else if (complete && ['participants', 'instructors'].includes(collection) && depth === 2)
        add(groups, 'participants_and_instructor', doc);
      else if (
        complete &&
        ((['courses', 'course_catalog_content'].includes(collection) && depth === 2) ||
          (collection === 'courses' && child === 'days' && depth === 4))
      )
        add(groups, 'course_copies', doc);
      else blockers.push(`Unexpected TEST document: ${doc.path}`);
    } else if (
      ['participant_management', 'participant_management_active_owner'].includes(collection) &&
      (participants.has(data.participantId) || accounts.has(data.accountId))
    ) {
      if (participants.has(data.participantId) && accounts.has(data.accountId))
        add(groups, 'participant_management', doc);
      else blockers.push(`Participant shared by TEST and LIVE: ${doc.path}`);
    } else if (
      ['instructor_relationships', 'participant_blocks'].includes(collection) &&
      participants.has(data.participantId)
    ) {
      if (data.status === (collection === 'participant_blocks' ? 'removed' : 'revoked'))
        add(groups, 'instructor_links', doc);
      else blockers.push(`Active link between TEST and LIVE: ${doc.path}`);
    } else if (linked) {
      if (['activity_logs', 'command_idempotency'].includes(collection))
        add(retained, collection, doc);
      else blockers.push(`LIVE document refers to TEST: ${doc.path}`);
    }
  }
  return { groups, retained, blockers, ids: [...ids].sort(), accounts: [...accounts].sort() };
}

function countBlockers(actual, expected, label) {
  return [...new Set([...Object.keys(actual), ...Object.keys(expected)])]
    .filter((key) => (actual[key]?.length ?? 0) !== (expected[key] ?? 0))
    .map((key) => `${label} ${key}: ${actual[key]?.length ?? 0}, expected ${expected[key] ?? 0}`);
}

/** Digest of what will be deleted or disabled, and nothing that changes on its own. */
const manifestSha = ({ project, documents, files, accounts, residue }) =>
  sha256({ project, documents, files, accounts, residue });

async function readAll({ db, auth, bucket }) {
  const documents = [];
  const walk = async (collection) => {
    const refs = await collection.listDocuments();
    if (!refs.length) return;
    const snapshots = await db.getAll(...refs);
    await Promise.all(
      snapshots.map(async (snapshot) => {
        if (snapshot.exists)
          documents.push({
            path: snapshot.ref.path,
            data: snapshot.data(),
            updateTime: snapshot.updateTime,
          });
        await Promise.all((await snapshot.ref.listCollections()).map(walk));
      })
    );
  };
  const [collections, page, [objects]] = await Promise.all([
    db.listCollections(),
    auth.listUsers(1000),
    bucket.getFiles(),
  ]);
  if (page.pageToken) throw Error('BLOCKED: more than 1000 accounts');
  await Promise.all(collections.map(walk));
  documents.sort((a, b) => (a.path < b.path ? -1 : 1));
  return {
    documents,
    users: page.users,
    files: objects.map(({ name, metadata }) => ({
      name,
      generation: String(metadata.generation),
      md5: metadata.md5Hash ?? '',
      size: Number(metadata.size),
      references: strings(metadata.metadata ?? {}),
    })),
  };
}

const versionOf = ({ updateTime }) => `${updateTime.seconds}.${updateTime.nanoseconds}`;
const fileRecord = ({ name, generation, md5, size }) => ({ name, generation, md5, size });

function buildManifest(state, project) {
  const result = classify(state.documents);
  const touched = ({ name, references }) =>
    result.ids.some((id) => name.includes(id) || references.some((text) => text.includes(id)));
  const files = state.files.filter(touched).map(fileRecord);
  const accounts = result.accounts.filter((uid) => state.users.some((user) => user.uid === uid));
  const sessions = [
    ...new Set(
      state.documents
        .filter(({ path: name }) => SIGNAL_COLLECTIONS.includes(name.split('/')[0]))
        .map(({ data }) => (data.dataScope === 'test' ? data.testSessionId : undefined))
        .filter(Boolean)
    ),
  ];
  const blockers = [
    ...result.blockers,
    ...countBlockers(result.groups, EXPECTED.documents, 'documents'),
    ...countBlockers(result.retained, EXPECTED.retained, 'retained'),
    ...files
      .filter(({ name }) => !/^participant-avatars\/[0-9a-f]{64}\/avatar\.jpg$/.test(name))
      .map(({ name }) => `Unexpected TEST file: ${name}`),
  ];
  if (files.length !== EXPECTED.files) blockers.push(`files: ${files.length}`);
  if (accounts.length !== EXPECTED.accounts || result.accounts.length !== EXPECTED.accounts)
    blockers.push(`accounts: ${accounts.length} of ${result.accounts.length}`);
  if (sessions.length !== 1) blockers.push(`sessions behind signals: ${sessions.length}`);

  const byPath = new Map(state.documents.map((doc) => [doc.path, doc]));
  const documents = Object.entries(result.groups).flatMap(([group, paths]) =>
    paths.map((name) => ({
      path: name,
      group,
      version: versionOf(byPath.get(name)),
      hash: sha256(byPath.get(name).data),
    }))
  );
  const manifest = {
    project,
    documents,
    files,
    accounts,
    residue: sessions.flatMap((id) =>
      SIGNAL_COLLECTIONS.map(
        (name) => `client_read_runtime/test/sessions/${id}/collections/${name}`
      )
    ),
    retained: result.retained,
    ids: result.ids,
  };
  return { manifest: { sha256: manifestSha(manifest), ...manifest }, blockers };
}

/** Hashes of everything outside the manifest, for the comparison after the deletion. */
function liveBaseline(state, manifest) {
  const removed = new Set([...manifest.documents.map((doc) => doc.path), ...manifest.residue]);
  const removedFiles = new Set(manifest.files.map(({ name }) => name));
  return {
    documents: Object.fromEntries(
      state.documents
        .filter((doc) => !removed.has(doc.path))
        .map((doc) => [doc.path, sha256(doc.data)])
    ),
    files: Object.fromEntries(
      state.files
        .filter(({ name }) => !removedFiles.has(name))
        .map((file) => [file.name, sha256(fileRecord(file))])
    ),
    // Sign-in times change on their own; identity, providers and access must not.
    accounts: Object.fromEntries(
      state.users
        .filter(({ uid }) => !manifest.accounts.includes(uid))
        .map((user) => [
          user.uid,
          sha256({
            disabled: user.disabled,
            email: user.email ?? null,
            emailVerified: user.emailVerified,
            claims: user.customClaims ?? {},
            providers: user.providerData.map(({ providerId }) => providerId).sort(),
          }),
        ])
    ),
  };
}

function compareLive(before, after) {
  const changes = { service: [], review: [] };
  for (const kind of ['documents', 'files', 'accounts'])
    for (const key of new Set([...Object.keys(before[kind]), ...Object.keys(after[kind])])) {
      if (before[kind][key] === after[kind][key]) continue;
      const what = !after[kind][key] ? 'missing' : !before[kind][key] ? 'added' : 'changed';
      const service = kind === 'documents' && SERVICE_PATHS.some((pattern) => pattern.test(key));
      changes[service ? 'service' : 'review'].push(`${what} ${kind}: ${key}`);
    }
  return changes;
}

const readJson = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const writeJson = (dir, name, value) =>
  fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });

function approvedManifest(dir, sha, phrase, action, project) {
  const manifest = readJson(dir, 'manifest.json');
  if (manifest.project !== project) throw Error('BLOCKED: manifest of another project');
  if (!sha || manifest.sha256 !== sha || manifestSha(manifest) !== sha)
    throw Error('BLOCKED: manifest does not match the approved SHA-256');
  if (phrase !== PHRASES[action]) throw Error(`BLOCKED: confirm with "${PHRASES[action]}"`);
  return manifest;
}

async function dryRun(io, dir) {
  await io.probe();
  const state = await readAll(io);
  const { manifest, blockers } = buildManifest(state, io.project);
  if (blockers.length) throw Error(`BLOCKED:\n${blockers.join('\n')}`);
  fs.mkdirSync(dir, { recursive: false });
  writeJson(dir, 'manifest.json', manifest);
  writeJson(dir, 'live-at-dry-run.json', liveBaseline(state, manifest));
  return manifest;
}

/** Reversible. Runs first, so that no new ID token can appear while old ones expire. */
async function fence(io, dir, sha, phrase) {
  const manifest = approvedManifest(dir, sha, phrase, 'fence', io.project);
  for (const uid of manifest.accounts) {
    await io.auth.updateUser(uid, { disabled: true });
    await io.auth.revokeRefreshTokens(uid);
  }
  return fenceReadyAt(io, manifest);
}

async function fenceReadyAt(io, manifest) {
  let ready = 0;
  for (const uid of manifest.accounts) {
    const user = await io.auth.getUser(uid).catch((error) => {
      if (error.code === 'auth/user-not-found') return undefined;
      throw error;
    });
    if (!user) continue; // deleted by an earlier, interrupted apply
    if (!user.disabled) throw Error(`BLOCKED: TEST account is not disabled: ${uid}`);
    ready = Math.max(ready, Date.parse(user.tokensValidAfterTime) + TOKEN_DRAIN_MS);
  }
  if (!Number.isFinite(ready)) throw Error('BLOCKED: revocation time is unknown');
  return ready;
}

async function apply(io, dir, sha, phrase) {
  const manifest = approvedManifest(dir, sha, phrase, 'apply', io.project);
  const ready = await fenceReadyAt(io, manifest);
  if (io.now() < ready)
    throw Error(`BLOCKED: old tokens may live until ${new Date(ready).toISOString()}`);
  await io.probe();

  const state = await readAll(io);
  const present = new Map(state.documents.map((doc) => [doc.path, doc]));
  const documentsLeft = manifest.documents.filter((doc) => present.has(doc.path));
  if (documentsLeft.length) {
    const fresh = buildManifest(state, io.project);
    if (fresh.blockers.length || fresh.manifest.sha256 !== sha)
      throw Error(`BLOCKED: data changed since the dry-run\n${fresh.blockers.join('\n')}`);
    const baseline = path.join(dir, 'live-before-apply.json');
    fs.rmSync(baseline, { force: true });
    writeJson(dir, 'live-before-apply.json', liveBaseline(state, manifest));
    // One atomic commit: a changed version of any single document cancels all of it.
    const batch = io.db.batch();
    for (const doc of manifest.documents)
      batch.delete(io.db.doc(doc.path), { lastUpdateTime: present.get(doc.path).updateTime });
    await batch.commit();
  }

  for (const file of manifest.files) {
    const live = state.files.find(({ name }) => name === file.name);
    if (!live) continue;
    if (live.generation !== file.generation) throw Error(`BLOCKED: file changed: ${file.name}`);
    await io.bucket.file(file.name).delete({ ifGenerationMatch: file.generation });
  }
  for (const uid of manifest.accounts)
    if (state.users.some((user) => user.uid === uid)) await io.auth.deleteUser(uid);
  return { documents: documentsLeft.length };
}

async function finish(io, dir, sha, phrase) {
  const manifest = approvedManifest(dir, sha, phrase, 'finish', io.project);
  let state = await readAll(io);
  const signals = state.documents.filter(({ path: name }) =>
    name.startsWith('client_read_runtime/test/')
  );
  const foreign = signals.filter(({ path: name }) => !manifest.residue.includes(name));
  if (foreign.length) throw Error(`BLOCKED: unexpected signals: ${foreign.map((s) => s.path)}`);
  if (signals.length) {
    const batch = io.db.batch();
    for (const doc of signals)
      batch.delete(io.db.doc(doc.path), { lastUpdateTime: doc.updateTime });
    await batch.commit();
    state = await readAll(io);
  }

  const problems = [];
  const left = classify(state.documents, manifest.ids);
  problems.push(...left.blockers);
  problems.push(...countBlockers(left.groups, {}, 'documents left'));
  problems.push(...countBlockers(left.retained, EXPECTED.retained, 'retained'));
  for (const { name } of state.files)
    if (manifest.ids.some((id) => name.includes(id))) problems.push(`file left: ${name}`);
  for (const { uid } of state.users)
    if (manifest.accounts.includes(uid)) problems.push(`account left: ${uid}`);
  await io.probe();
  const live = compareLive(readJson(dir, 'live-before-apply.json'), liveBaseline(state, manifest));
  return { signalsRemoved: signals.length, problems, live };
}

/** The deployed server must refuse a TEST request before it reads anything. */
async function probeProduction() {
  for (const name of ['queryCourseCatalogReadModels', 'executeGuestCanonicalCommand']) {
    const response = await fetch(`https://us-central1-${PROJECT}.cloudfunctions.net/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { requestedTestSessionId: 'retired' } }),
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.json().catch(() => ({}));
    if (response.status !== 403 || body.error?.details?.code !== 'TEST_SESSIONS_RETIRED')
      throw Error(`BLOCKED: ${name} does not refuse TEST requests (HTTP ${response.status})`);
  }
}

function productionIo() {
  const { createRequire } = require('node:module');
  const load = createRequire(path.join(__dirname, '../functions/package.json'));
  for (const name of ['FIRESTORE', 'FIREBASE_AUTH', 'FIREBASE_STORAGE'])
    if (process.env[`${name}_EMULATOR_HOST`]) throw Error('BLOCKED: emulator variables are set');
  process.env.GOOGLE_CLOUD_QUOTA_PROJECT = PROJECT; // user credentials default to Staging
  const { initializeApp, applicationDefault } = load('firebase-admin/app');
  initializeApp({
    credential: applicationDefault(),
    projectId: PROJECT,
    storageBucket: `${PROJECT}.firebasestorage.app`,
  });
  return {
    project: PROJECT,
    db: load('firebase-admin/firestore').getFirestore(),
    auth: load('firebase-admin/auth').getAuth(),
    bucket: load('firebase-admin/storage').getStorage().bucket(),
    probe: probeProduction,
    now: Date.now,
  };
}

async function main([action, dir, sha, phrase]) {
  if (!['dry-run', 'fence', 'apply', 'finish'].includes(action) || !dir)
    throw Error('Usage: caArch01TestDataCleanup.cjs dry-run|fence|apply|finish DIR [SHA PHRASE]');
  const io = productionIo();
  if (action === 'dry-run') {
    const manifest = await dryRun(io, dir);
    for (const { group, path: name } of manifest.documents) console.log(`${group}  ${name}`);
    for (const { name } of manifest.files) console.log(`file  ${name}`);
    for (const uid of manifest.accounts) console.log(`account  ${uid}`);
    for (const name of manifest.residue) console.log(`signal after deletion  ${name}`);
    console.log(`Nothing was changed. Manifest SHA-256: ${manifest.sha256}`);
  } else if (action === 'fence') {
    const ready = await fence(io, dir, sha, phrase);
    console.log(
      `TEST accounts disabled. Deletion is possible from ${new Date(ready).toISOString()}`
    );
  } else if (action === 'apply') {
    const { documents } = await apply(io, dir, sha, phrase);
    console.log(`Deleted ${documents} documents. Run finish after 10 minutes.`);
  } else {
    const result = await finish(io, dir, sha, phrase);
    console.log(JSON.stringify(result, null, 2));
    if (result.problems.length || result.live.review.length) process.exitCode = 1;
  }
}

module.exports = {
  EXPECTED,
  PHRASES,
  TOKEN_DRAIN_MS,
  apply,
  classify,
  compareLive,
  dryRun,
  fence,
  finish,
};
if (require.main === module)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
