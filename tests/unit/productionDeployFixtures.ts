// CA-OPS-01 test fixtures: an emulated Production snapshot and planner inputs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import manifest from '../../scripts/productionIdentity.json';
import importedTransitions from '../../scripts/productionTransition.cjs';
import testOnly from '../../scripts/release/testOnlyIndexes.json';
import {
  canonicalIndex,
  desiredIndexes,
  normalizeRules,
} from '../../scripts/release/releasePlanner.mjs';
import { buildApproval } from '../../scripts/release/releaseApproval.mjs';
import { WEB_APP } from '../../scripts/release/releaseEnvironment.mjs';

const require = createRequire(import.meta.url);
const { nameOf } = require('../../scripts/productionFunctions.cjs');
const project = manifest.project;
const ids = Object.keys(manifest.functions) as (keyof typeof manifest.functions)[];
const repoIndexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8'));
const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');

export const OLD = 'a'.repeat(40);
export const NEW = 'b'.repeat(40);

// What Vite reads on a computer that is ready for a Production Hosting release.
export const webEnvironment = (overrides: Record<string, string> = {}): Record<string, string> => ({
  VITE_FIREBASE_API_KEY: 'test-api-key',
  VITE_FIREBASE_APP_ID: WEB_APP.id,
  VITE_FIREBASE_AUTH_DOMAIN: 'auth.example.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: manifest.number,
  VITE_FIREBASE_PROJECT_ID: project,
  VITE_FIREBASE_STORAGE_BUCKET: project + '.firebasestorage.app',
  ...overrides,
});

export function liveIndexes() {
  const { live } = desiredIndexes(repoIndexes.indexes, testOnly.indexes);
  return live.map((index: { collectionGroup: string }, n: number) => ({
    ...canonicalIndex(index),
    name: `projects/${project}/databases/(default)/collectionGroups/${index.collectionGroup}/indexes/i${n}`,
    state: 'READY',
  }));
}

export function snapshotOf({
  fnSha = OLD,
  hostingSha = OLD,
  shas = {} as Record<string, string>,
} = {}) {
  const build = (sha: string) => ({
    commitSha: sha,
    buildTimestamp: '2026-12-01T00:00:00.000Z',
    environment: 'production',
    dirty: false,
    firebaseProjectId: project,
  });
  return {
    project,
    principal: 'owner@example.com',
    functions: Object.fromEntries(
      ids.map((id) => [
        id,
        {
          name: nameOf(id),
          state: 'ACTIVE',
          revision: id.toLowerCase().slice(0, 50) + '-00001-abc',
          service: `projects/${project}/locations/us-central1/services/${id.toLowerCase()}`,
          sha: shas[id] ?? fnSha,
          dirty: false,
          allTrafficOnLatestRevision: true,
        },
      ])
    ) as Record<string, any>,
    hosting: {
      versions: { [project]: 'a'.repeat(16), carveacademy: 'b'.repeat(16) },
      builds: { [project]: build(hostingSha), carveacademy: build(hostingSha) } as Record<
        string,
        any
      >,
    },
    rules: {
      firestore: {
        ruleset: `projects/${project}/rulesets/f1`,
        hash: normalizeRules(readFileSync('firestore.rules')),
      },
      storage: {
        ruleset: `projects/${project}/rulesets/s1`,
        hash: normalizeRules(readFileSync('storage.rules')),
      },
    } as Record<string, any>,
    indexes: liveIndexes() as any[],
    projectIamEtag: 'etag-1',
  };
}

export function candidateOf(sha = NEW, overrides: Record<string, unknown> = {}) {
  return {
    sha,
    manifest: structuredClone(manifest),
    rules: {
      firestore: normalizeRules(readFileSync('firestore.rules')),
      storage: normalizeRules(readFileSync('storage.rules')),
    },
    indexes: {
      repo: repoIndexes.indexes,
      testOnly: testOnly.indexes,
      fieldOverrides: repoIndexes.fieldOverrides,
    },
    ...overrides,
  };
}

// changed: Functions whose source differs at NEW. files: shared modules per Function.
export function analysisOf({
  changed = [] as string[],
  paths = [] as string[],
  global = false,
  files = {} as Record<string, string[]>,
  missing = [] as string[],
} = {}) {
  return {
    fingerprints: (sha: string) =>
      missing.includes(sha)
        ? null
        : {
            sha,
            global: global && sha === NEW ? 'g2' : 'g1',
            functions: Object.fromEntries(
              ids.map((id) => [
                id,
                {
                  hash: sha256((sha === NEW && (changed.includes(id) || global) ? 'n' : 'o') + id),
                  files: files[id] ?? ['functions/src/' + id + '.ts'],
                },
              ])
            ),
          },
    changedPaths: (from: string) => (missing.includes(from) ? null : paths),
    manifestAt: () => structuredClone(manifest),
    fileAt: (_sha: string, path: string) =>
      path === 'firestore.indexes.json' ? readFileSync(path, 'utf8') : null,
  };
}

// ---------- guard extensions ----------
const proof = { status: 'PASS', digest: 'c'.repeat(64) };
export function releaseApproval(p: any, snapshot: any, extra: Record<string, unknown> = {}) {
  const approval: any = buildApproval({
    plan: p,
    snapshot,
    confirmation: {
      phrases: p.confirmations,
      confirmedAt: new Date().toISOString(),
      channel: 'injected',
    },
    now: Date.now() - 1000,
  });
  approval.evidence = {
    candidateReview: proof,
    compatibility: proof,
    rollback: proof,
    transitionOrder: proof,
    isolation: proof,
    newFunctionsRollback: proof,
    iam: {
      ...proof,
      method: 'automated-iam-check',
      principal: 'owner@example.com',
      bindings: 'PASS',
      effective: 'PASS',
    },
  };
  return Object.assign(approval, extra);
}

// The transition as it ran in Production on 22.12.2026. The repository pins none now, so the
// mechanism is exercised with this record.
export const CA_PERF_02 = Object.freeze({
  id: 'ca-perf-02',
  creates: Object.freeze(['scheduledReconcilePublicHome', 'syncPublicHomeInstructorRating']),
  publicationSwitch: 'public_read_model_state/home',
  schedulerTargets: Object.freeze(['scheduledReconcilePublicHome']),
});

// Vitest gives the .mjs runner and the native require() of the .cjs guard separate instances of
// the module. Tests must pin the same transition in both.
const instances: { pending: unknown }[] = [
  importedTransitions as any,
  require('../../scripts/productionTransition.cjs'),
];
export const REPOSITORY_TRANSITION = instances[1].pending;
export function pinTransition(transition: unknown) {
  for (const instance of instances) instance.pending = transition;
}
export const REPOSITORY_RETIREMENT = (instances[1] as any).retiring;
export function pinRetirement(retiring: unknown) {
  for (const instance of instances as any[]) instance.retiring = retiring;
}
export const REPOSITORY_RESIZE = (instances[1] as any).resizing;
export function pinResize(resizing: unknown) {
  for (const instance of instances as any[]) instance.resizing = resizing;
}
// CA-PERF-05: released on 29.12.2026, the repository is back to null. Pinned here so that the tests
// of the mechanism survive.
export const CHAT_STREAM_MEMORY = Object.freeze({
  function: 'chatMessagesStream',
  option: 'availableMemory',
  from: '256Mi',
  to: '512Mi',
});
// The deletion of the two Test Session Functions. Pinned here so that the tests of the mechanism
// survive the day the repository goes back to null.
export const CA_ARCH_01 = Object.freeze({
  id: 'ca-arch-01',
  deletes: Object.freeze(['executeTestSessionLifecycle', 'queryTestSessionReadModels']),
  sha: 'db62652562c8d1054e8c91c37bd0bc1adf7d7e0b',
});
