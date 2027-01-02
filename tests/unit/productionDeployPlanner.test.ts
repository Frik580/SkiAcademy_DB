// @vitest-environment node
// CA-OPS-01: release planner, Function fingerprints and guard extensions.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import manifest from '../../scripts/productionIdentity.json';
import testOnly from '../../scripts/release/testOnlyIndexes.json';
import {
  canonicalIndex,
  desiredIndexes,
  hostingRelevant,
  indexKey,
  isMigrationPath,
  normalizeRules,
  planRelease,
  renderPlan,
} from '../../scripts/release/releasePlanner.mjs';
import {
  computeFunctionFingerprints,
  createGitTreeReader,
} from '../../scripts/release/functionsFingerprint.mjs';
import { approvedIndexSet, validatePlan } from '../../scripts/productionRelease.mjs';
import {
  NEW,
  OLD,
  analysisOf,
  candidateOf,
  releaseApproval,
  snapshotOf,
} from './productionDeployFixtures';

import { collectSnapshot } from '../../scripts/release/productionSnapshot.mjs';

const require = createRequire(import.meta.url);
const { makePolicy, nameOf, functionsOnly } = require('../../scripts/productionFunctions.cjs');
const { serviceOf } = require('../../scripts/productionInitial.cjs');
const project = manifest.project;
const ids = Object.keys(manifest.functions) as (keyof typeof manifest.functions)[];
const repoIndexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8'));
const plan = (args: { snapshot?: any; candidate?: any; analysis?: any; options?: any } = {}) =>
  planRelease({
    snapshot: args.snapshot ?? snapshotOf(),
    candidate: args.candidate ?? candidateOf(),
    analysis: args.analysis ?? analysisOf(),
    options: args.options,
  });

// The registry is empty since CA-ARCH-01 A6; the guard itself is checked on a synthetic entry.
const testOnlyIndex = {
  collectionGroup: 'notifications',
  queryScope: 'COLLECTION',
  fields: [
    { fieldPath: 'testSessionId', order: 'ASCENDING' },
    { fieldPath: 'timestamp', order: 'DESCENDING' },
  ],
};
const candidateWithTestOnly = () =>
  candidateOf(NEW, {
    indexes: {
      repo: [...repoIndexes.indexes, testOnlyIndex],
      testOnly: [testOnlyIndex],
      fieldOverrides: repoIndexes.fieldOverrides,
    },
  });

describe('CA-OPS-01 planner scenarios', () => {
  it('reports NO_CHANGES when every surface is equivalent (docs-only candidate)', () => {
    const p = plan({ analysis: analysisOf({ paths: ['docs/x.md', 'tests/unit/x.test.ts'] }) });
    expect(p.status).toBe('NO_CHANGES');
    expect(p.phases).toEqual([]);
    expect(Object.values(p.components.functions.operations).every((op) => op === 'SKIP')).toBe(
      true
    );
    expect(p.confirmations).toEqual([]);
  });

  it('plans Hosting only for a client change', () => {
    const p = plan({ analysis: analysisOf({ paths: ['src/App.tsx'] }) });
    expect(p.status).toBe('READY');
    expect(p.phases).toEqual(['hosting']);
    expect(p.components.hosting.action).toBe('DEPLOY');
    expect(p.risk).toBe('STANDARD');
    expect(p.confirmations).toEqual(['DEPLOY']);
  });

  it('ignores root package.json script changes for Hosting but not dependency changes', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const withFile = (next: unknown) => ({
      ...analysisOf({ paths: ['package.json'] }),
      fileAt: (sha: string, path: string) =>
        path === 'package.json' ? JSON.stringify(sha === NEW ? next : pkg) : null,
    });
    const scriptsOnly = { ...pkg, scripts: { ...pkg.scripts, extra: 'node x' } };
    expect(plan({ analysis: withFile(scriptsOnly) }).status).toBe('NO_CHANGES');
    const dependency = { ...pkg, dependencies: { ...pkg.dependencies, leftpad: '1.0.0' } };
    expect(plan({ analysis: withFile(dependency) }).components.hosting.action).toBe('DEPLOY');
  });

  it('deploys exactly one Function when only its source changed', () => {
    const p = plan({
      analysis: analysisOf({
        changed: ['protectedImages'],
        paths: ['functions/src/security/protectedImagesHttp.ts'],
      }),
    });
    expect(p.phases).toEqual(['functions']);
    expect(p.components.functions.targets).toEqual(['protectedImages']);
    expect(
      Object.values(p.components.functions.operations).filter((op) => op === 'SKIP')
    ).toHaveLength(ids.length - 1);
    expect(p.components.functions.expectedSha.protectedImages).toBe(NEW);
    expect(p.components.functions.expectedSha.optimizeImage).toBe(OLD);
    expect(p.risk).toBe('STANDARD');
  });

  it('widens to every Function that transitively uses a changed shared module', () => {
    const shared = ['protectedImages', 'optimizeImage', 'bookingChatMedia', 'mutateChatMessage'];
    const p = plan({
      analysis: analysisOf({
        changed: shared,
        paths: ['functions/src/security/mediaTypePolicy.ts'],
        files: Object.fromEntries(
          shared.map((id) => [id, ['functions/src/security/mediaTypePolicy.ts']])
        ),
      }),
    });
    expect(p.components.functions.targets.sort()).toEqual([...shared].sort());
  });

  it('widens to the whole fleet when a shared build input changes', () => {
    const p = plan({
      analysis: analysisOf({ global: true, paths: ['functions/package-lock.json'] }),
    });
    expect(p.components.functions.targets).toHaveLength(ids.length);
    expect(p.riskReasons.some((r) => r.code === 'DEPENDENCIES' && r.level === 'ELEVATED')).toBe(
      true
    );
  });

  it('treats mixed live SHAs as normal and deploys nothing when all are equivalent', () => {
    const mixed = Object.fromEntries(ids.slice(0, 10).map((id) => [id, 'c'.repeat(40)]));
    const p = plan({ snapshot: snapshotOf({ shas: mixed }) });
    expect(p.status).toBe('NO_CHANGES');
  });

  it('patches a Function whose deployed commit is unavailable or whose isolation is unknown', () => {
    const p = plan({
      snapshot: snapshotOf({ shas: { protectedImages: 'd'.repeat(40) } }),
      analysis: analysisOf({ missing: ['d'.repeat(40)] }),
    });
    expect(p.components.functions.targets).toEqual(['protectedImages']);
    expect(p.components.functions.reasons.protectedImages).toMatch(/unavailable/);
  });

  it('classifies a Rules change as ELEVATED and orders it after Functions', () => {
    const snapshot = snapshotOf();
    snapshot.rules.firestore.hash = 'other';
    const p = plan({
      snapshot,
      analysis: analysisOf({ changed: ['protectedImages'], paths: ['firestore.rules'] }),
    });
    expect(p.phases).toEqual(['functions', 'firestore']);
    expect(p.risk).toBe('ELEVATED');
    expect(p.confirmations).toEqual(['DEPLOY']);
  });

  it('adds a LIVE index first and never publishes TEST-only indexes', () => {
    const snapshot = snapshotOf();
    const removed = snapshot.indexes.shift();
    const p = plan({ snapshot, candidate: candidateWithTestOnly() });
    expect(p.phases).toEqual(['indexes']);
    expect(p.components.indexes.create).toEqual([canonicalIndex(removed)]);
    expect(p.risk).toBe('ELEVATED');
  });

  it('blocks when a TEST-only index exists in Production', () => {
    const snapshot = snapshotOf();
    snapshot.indexes.push({
      ...canonicalIndex(testOnlyIndex),
      name: 'projects/x/databases/(default)/collectionGroups/notifications/indexes/t',
      state: 'READY',
    });
    const p = plan({ snapshot, candidate: candidateWithTestOnly() });
    expect(p.blocked.map((b) => b.code)).toContain('TEST_INDEX_IN_PRODUCTION');
  });

  it('keeps unmanaged live indexes and deletes only explicitly allowed ones as CRITICAL', () => {
    const snapshot = snapshotOf();
    const extra = {
      collectionGroup: 'x',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'a', order: 'ASCENDING' },
        { fieldPath: '__name__', order: 'ASCENDING' },
      ],
      name: 'projects/ski-school-8f3ca/databases/(default)/collectionGroups/x/indexes/extra',
      state: 'READY',
    };
    snapshot.indexes.push(extra);
    const kept = plan({ snapshot });
    expect(kept.status).toBe('NO_CHANGES');
    expect(kept.components.indexes.unmanagedLive).toEqual([extra.name]);
    const deleting = plan({ snapshot, options: { allowIndexDeletion: [extra.name] } });
    expect(deleting.risk).toBe('CRITICAL');
    expect(deleting.confirmations).toEqual(['DEPLOY', 'DELETE 1 INDEXES']);
    expect(plan({ snapshot, options: { allowIndexDeletion: ['projects/nope'] } }).status).toBe(
      'BLOCKED'
    );
  });

  it('plans the full release of every managed component', () => {
    const p = plan({ options: { scope: 'full' } });
    expect(p.phases).toEqual(['functions', 'firestore', 'storage', 'hosting']);
    expect(p.components.functions.targets).toHaveLength(ids.length);
  });

  it('synchronizes carveacademy without rebuilding when only the clone differs', () => {
    const snapshot = snapshotOf({ hostingSha: NEW });
    snapshot.hosting.builds.carveacademy = {
      ...snapshot.hosting.builds.carveacademy,
      commitSha: OLD,
    };
    const p = plan({ snapshot });
    expect(p.components.hosting.action).toBe('SYNC');
    expect(p.phases).toEqual(['hosting']);
  });

  it('blocks Function deletion or rename', () => {
    const snapshot = snapshotOf();
    snapshot.functions.legacyThing = { ...snapshot.functions.protectedImages, name: 'x' };
    const p = plan({ snapshot });
    expect(p.status).toBe('BLOCKED');
    expect(p.risk).toBe('CRITICAL');
    expect(p.blocked.map((b) => b.code)).toContain('DELETE_FUNCTION');
  });

  it('blocks IAM, profile and Scheduler definition changes that need their own procedure', () => {
    const iam = candidateOf();
    iam.manifest.bindings.runtime.project.push('roles/owner');
    expect(plan({ candidate: iam }).blocked.map((b) => b.code)).toContain('IAM_CHANGE');
    const scheduled = candidateOf();
    const id = ids.find((x) => manifest.functions[x].type === 'scheduler')!;
    (scheduled.manifest.functions as any)[id].schedule = 'every 1 minutes';
    expect(plan({ candidate: scheduled }).blocked.map((b) => b.code)).toContain(
      'GUARD_MANAGED_CHANGE'
    );
  });

  it('requires an explicit acknowledgement for data migrations', () => {
    const p = plan({
      analysis: analysisOf({
        changed: ['protectedImages'],
        paths: ['functions/scripts/guestConfirmationQueueMigration.cjs'],
      }),
    });
    expect(p.risk).toBe('CRITICAL');
    expect(p.confirmations).toContain('MIGRATION');
  });

  it('narrows by --function but refuses to split a shared change', () => {
    const shared = ['protectedImages', 'optimizeImage'];
    const analysis = analysisOf({
      changed: [...shared, 'claimGuestProfile'],
      paths: [
        'functions/src/security/mediaTypePolicy.ts',
        'functions/src/security/claimGuestProfile.ts',
      ],
      files: {
        protectedImages: ['functions/src/security/mediaTypePolicy.ts'],
        optimizeImage: ['functions/src/security/mediaTypePolicy.ts'],
        claimGuestProfile: ['functions/src/security/claimGuestProfile.ts'],
      },
    });
    const split = plan({
      analysis,
      options: { scope: 'functions', functions: ['protectedImages'] },
    });
    expect(split.blocked.map((b) => b.code)).toContain('SPLIT_SHARED_CHANGE');
    const narrowed = plan({ analysis, options: { scope: 'functions', functions: shared } });
    expect(narrowed.status).toBe('READY');
    expect(narrowed.components.functions.targets.sort()).toEqual([...shared].sort());
    expect(narrowed.deferred).toEqual(['claimGuestProfile']);
  });

  it('never touches Functions from a Hosting, Rules or indexes scope', () => {
    const analysis = analysisOf({
      changed: ['protectedImages'],
      paths: ['src/App.tsx', 'functions/src/security/protectedImagesHttp.ts'],
    });
    for (const scope of ['hosting', 'rules', 'indexes']) {
      const p = plan({ analysis, options: { scope } });
      expect(p.phases).not.toContain('functions');
      expect(p.components.functions.targets).toEqual([]);
      expect(Object.values(p.components.functions.operations).every((op) => op === 'SKIP')).toBe(
        true
      );
    }
    expect(plan({ analysis, options: { scope: 'hosting' } }).phases).toEqual(['hosting']);
  });

  it('plans a Function again when its label is new but the running commit is not', () => {
    const snapshot = snapshotOf({ fnSha: NEW, hostingSha: NEW });
    for (const fn of Object.values(snapshot.functions)) fn.labelSha = NEW;
    snapshot.functions.syncClientUserSignal.sha = OLD;
    const p = plan({ snapshot, analysis: analysisOf({ changed: ['syncClientUserSignal'] }) });
    expect(p.components.functions.targets).toEqual(['syncClientUserSignal']);
    expect(renderPlan(p)).toMatch(/syncClientUserSignal: labelled bbbbbbbb but runs aaaaaaaa/);
  });

  it('renders a compact human plan', () => {
    const text = renderPlan(
      plan({ analysis: analysisOf({ changed: ['protectedImages'], paths: ['src/a.ts'] }) })
    );
    expect(text).toMatch(/PATCH protectedImages/);
    expect(text).toMatch(/Confirmations required: DEPLOY/);
  });
});

describe('CA-OPS-01 snapshot', () => {
  const index = { fields: [], queryScope: 'COLLECTION', state: 'READY' };
  const read = (revisions: Record<string, any>) =>
    collectSnapshot(
      {
        principal: 'owner@example.com',
        projectPolicy: async () => ({ etag: 'e' }),
        get: async (service: string, path: string) => {
          if (service === 'cloudfunctions')
            return {
              functions: ['a', 'b', 'c'].map((id) => ({
                name: 'projects/p/locations/r/functions/' + id,
                state: 'ACTIVE',
                labels: { commit_sha: NEW, commit_dirty: 'false' },
                serviceConfig: {
                  service: 'projects/p/locations/r/services/' + id,
                  ...(id === 'c' ? {} : { revision: id + '-00001-abc' }),
                },
              })),
            };
          if (service === 'run') {
            const id = path.match(/services\/(\w+)\/revisions/)![1];
            return { name: path.slice(3), labels: revisions[id], ...revisions[id]?.override };
          }
          if (service === 'firebasehosting') {
            const name = path.match(/sites\/[^/]+/)![0] + '/versions/v1';
            return { releases: [{ version: { name, status: 'FINALIZED' } }] };
          }
          if (service === 'firestore')
            return {
              indexes: [{ ...index, name: 'projects/p/databases/d/collectionGroups/g/indexes/1' }],
            };
          if (path.includes('/releases/'))
            return { rulesetName: 'projects/' + project + '/rulesets/r' };
          return { source: { files: [{ content: 'rules' }] } };
        },
      } as any,
      { fetchImpl: (async () => ({ ok: false })) as any }
    );
  const clean = (sha: string) => ({ commit_sha: sha, commit_dirty: 'false' });

  it('takes the commit from the Cloud Run revision, not from the Function label', async () => {
    const { functions } = (await read({ a: clean(NEW), b: clean(OLD) })) as any;
    expect(functions.a).toMatchObject({ sha: NEW, labelSha: NEW, dirty: false });
    expect(functions.b).toMatchObject({ sha: OLD, labelSha: NEW, dirty: false });
    expect(functions.c).toMatchObject({ sha: null, dirty: true });
  });

  it('never trusts an unlabelled, dirty or foreign revision', async () => {
    const { functions } = (await read({
      a: undefined,
      b: { commit_sha: NEW, commit_dirty: 'true' },
    })) as any;
    expect(functions.a).toMatchObject({ sha: null, dirty: true });
    expect(functions.b).toMatchObject({ sha: NEW, dirty: true });
    await expect(read({ a: clean(NEW), b: { override: { name: 'x/other' } } })).rejects.toThrow(
      'unexpected revision of b'
    );
  });
});

describe('CA-OPS-01 path policy', () => {
  it('keeps release tooling and docs out of the Hosting artifact decision', () => {
    expect(hostingRelevant('docs/a.md')).toBe(false);
    expect(hostingRelevant('scripts/productionRelease.mjs')).toBe(false);
    expect(hostingRelevant('scripts/hostingBuildInfoPlugin.mjs')).toBe(true);
    expect(hostingRelevant('src/App.tsx')).toBe(true);
    expect(hostingRelevant('packages/shared-domain/src/index.ts')).toBe(true);
    expect(hostingRelevant('package.json')).toBe(true);
    expect(hostingRelevant('eslint.config.mjs')).toBe(false);
    expect(isMigrationPath('functions/scripts/backfillBookingAttendanceOutcomeWork.cjs')).toBe(
      true
    );
    expect(isMigrationPath('functions/scripts/guestConfirmationQueueMigration.test.cjs')).toBe(
      false
    );
  });

  it('has no TEST-only indexes left: every repository index belongs to both environments', () => {
    const { live, excluded, missingTestOnly } = desiredIndexes(
      repoIndexes.indexes,
      testOnly.indexes
    );
    expect(live).toHaveLength(repoIndexes.indexes.length);
    expect(excluded).toEqual([]);
    expect(missingTestOnly).toEqual([]);
  });

  it('keeps the ten retired Production indexes until each deletion is confirmed (A6)', () => {
    const snapshot = snapshotOf();
    const retired = Array.from({ length: 10 }, (_, n) => ({
      ...canonicalIndex({ ...testOnlyIndex, collectionGroup: `retired_${n}` }),
      name: `projects/${project}/databases/(default)/collectionGroups/retired_${n}/indexes/r${n}`,
      state: 'READY',
    }));
    snapshot.indexes.push(...retired);
    expect(plan({ snapshot }).status).toBe('NO_CHANGES');
    const options = { scope: 'indexes', allowIndexDeletion: retired.map((i) => i.name) };
    const p = plan({ snapshot, options });
    expect(p.phases).toEqual(['indexes']);
    expect(p.confirmations).toEqual(['DEPLOY', 'DELETE 10 INDEXES']);
    const kept = { ...options, allowIndexDeletion: [snapshot.indexes[0].name] };
    expect(plan({ snapshot, options: kept }).status).toBe('BLOCKED');
  });
});

describe('CA-OPS-01 Function fingerprints on git trees', () => {
  // A throwaway repository with its own history: CI checks out a shallow clone, so the tests
  // must not depend on historical commits of this repository.
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  const commit = (dir: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'x');
    return git(dir, 'rev-parse', 'HEAD');
  };

  it('isolates a change to the Functions that import the changed module', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ca-ops-01-fp-'));
    try {
      git(dir, 'init', '-q');
      const base = commit(dir, {
        'functions/package.json': '{"name":"f","version":"1.0.0"}',
        'functions/src/index.ts':
          "export { alpha } from './alpha/alphaHttp';\nexport { beta } from './beta/betaHttp';\n",
        'functions/src/alpha/alphaHttp.ts':
          "import { shared } from '../shared/util';\nexport const alpha = () => shared;\n",
        'functions/src/beta/betaHttp.ts': 'export const beta = () => 2;\n',
        'functions/src/shared/util.ts': 'export const shared = 1;\n',
      });
      const shared = commit(dir, { 'functions/src/shared/util.ts': 'export const shared = 3;\n' });
      const docs = commit(dir, { 'docs/note.md': 'text\n' });
      const global = commit(dir, { 'functions/package.json': '{"name":"f","version":"1.0.1"}' });
      const reader = createGitTreeReader(dir);
      const ids = ['alpha', 'beta'];
      const fp = (sha: string) => computeFunctionFingerprints({ reader, sha, ids });
      const changed = (a: any, b: any) =>
        ids.filter((id) => a.functions[id].hash !== b.functions[id].hash);
      const [a, b, c, d] = [base, shared, docs, global].map(fp);
      expect(ids.every((id) => a.functions[id].hash)).toBe(true);
      expect(changed(a, b)).toEqual(['alpha']);
      expect(a.global).toBe(b.global);
      expect(changed(b, c)).toEqual([]);
      expect(c.global).not.toBe(d.global);
      expect(fp(base)).toEqual(a); // stable for an identical tree
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('follows the lazily imported handler of a Function', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ca-ops-01-fp-'));
    try {
      git(dir, 'init', '-q');
      const base = commit(dir, {
        'functions/package.json': '{"name":"f","version":"1.0.0"}',
        'functions/src/index.ts': `
          import './bootstrap';
          const register = (load) => load;
          export const alpha = register(() => import('./alpha'));
          export const beta = register(async () => (await import('./beta')).beta);
          export const dynamic = register((name) => import(name));
        `,
        'functions/src/alpha.ts': "export const alpha = () => import('./shared');\n",
        'functions/src/beta.ts': 'export const beta = () => 2;\n',
        'functions/src/shared.ts': 'export const shared = 1;\n',
        'functions/src/bootstrap.ts': 'globalThis.region = 1;\n',
      });
      const shared = commit(dir, { 'functions/src/shared.ts': 'export const shared = 3;\n' });
      const beta = commit(dir, { 'functions/src/beta.ts': 'export const beta = () => 4;\n' });
      const bootstrap = commit(dir, {
        'functions/src/bootstrap.ts': 'globalThis.region = 2;\n',
      });
      const reader = createGitTreeReader(dir);
      const [a, b, c, d] = [base, shared, beta, bootstrap].map(
        (sha) =>
          computeFunctionFingerprints({ reader, sha, ids: ['alpha', 'beta', 'dynamic'] }).functions
      );
      expect(a.alpha.files).toEqual([
        'functions/src/alpha.ts',
        'functions/src/bootstrap.ts',
        'functions/src/shared.ts',
      ]);
      expect(a.alpha.hash).not.toBe(b.alpha.hash);
      expect(a.beta.hash).toBe(b.beta.hash);
      expect(b.alpha.hash).toBe(c.alpha.hash);
      expect(b.beta.hash).not.toBe(c.beta.hash);
      // The module every Function runs first changes all of them.
      expect(c.alpha.hash).not.toBe(d.alpha.hash);
      expect(c.beta.hash).not.toBe(d.beta.hash);
      // What cannot be followed is treated as changed.
      expect(a.dynamic).toMatchObject({ hash: null, unknown: expect.any(String) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('treats the bundler and the stack helper as inputs of every Function', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ca-perf-08-fp-'));
    try {
      git(dir, 'init', '-q');
      const bundler = 'functions/scripts/bundleFunctions.cjs';
      const stacks = 'functions/src/observability/sourceMappedStacks.ts';
      const before = commit(dir, {
        'functions/package.json': '{"name":"f","main":"lib/index.js"}',
        'functions/src/index.ts':
          "export const alpha = () => import('./alpha');\nexport const beta = () => import('./beta');\n",
        'functions/src/alpha.ts': 'export const alpha = 1;\n',
        'functions/src/beta.ts': 'export const beta = 1;\n',
      });
      const bundled = commit(dir, {
        'functions/package.json': '{"name":"f","main":"lib/bundle/index.js"}',
        [bundler]: '1;\n',
        [stacks]: 'export const a = 1;\n',
      });
      const handler = commit(dir, { 'functions/src/alpha.ts': 'export const alpha = 2;\n' });
      const builder = commit(dir, { [bundler]: '2;\n' });
      const helper = commit(dir, { [stacks]: 'export const a = 2;\n' });
      const ids = ['alpha', 'beta'];
      const reader = createGitTreeReader(dir);
      const fp = (sha: string) => computeFunctionFingerprints({ reader, sha, ids }).functions;
      const changed = (from: string, to: string) => {
        const [a, b] = [fp(from), fp(to)];
        return ids.filter((id) => a[id].hash !== b[id].hash);
      };
      // The first bundled release and its rollback replace every Function, later ones do not.
      expect(changed(before, bundled)).toEqual(ids);
      expect(changed(bundled, before)).toEqual(ids);
      expect(changed(bundled, handler)).toEqual(['alpha']);
      expect(changed(handler, builder)).toEqual(ids);
      expect(changed(builder, helper)).toEqual(ids);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('resolves every Production Function at HEAD of this repository', () => {
    const reader = createGitTreeReader(process.cwd());
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const result = computeFunctionFingerprints({ reader, sha: head, ids });
    expect(ids.filter((id) => !result.functions[id].hash)).toEqual([]);
  }, 60000);
});

describe('CA-OPS-01 guard: planned release scope', () => {
  const single = () => plan({ analysis: analysisOf({ changed: ['protectedImages'] }) });

  it('accepts a selective Functions release with mixed SHAs and isolation evidence', () => {
    const s = snapshotOf();
    const approval = releaseApproval(single(), s);
    expect(approval.functionTargets).toEqual(['protectedImages']);
    expect(() => validatePlan(approval)).not.toThrow();
    expect(functionsOnly(approval)).toBe('functions:protectedImages');
  });

  it('rejects a foreign-commit SKIP without isolation evidence', () => {
    const approval = releaseApproval(single(), snapshotOf());
    delete approval.evidence.isolation;
    expect(() => validatePlan(approval)).toThrow(/isolation evidence/);
  });

  it('records a label that differs from the running commit, only for a planned release', () => {
    const s = snapshotOf();
    s.functions.optimizeImage.labelSha = NEW;
    s.functions.protectedImages.labelSha = OLD;
    const approval = releaseApproval(single(), s);
    expect(approval.baseline.functions.optimizeImage.labelSha).toBe(NEW);
    expect(approval.baseline.functions.protectedImages).not.toHaveProperty('labelSha');
    expect(() => validatePlan(approval)).not.toThrow();
    for (const labelSha of ['main', OLD]) {
      const wrong = structuredClone(approval);
      wrong.baseline.functions.optimizeImage.labelSha = labelSha;
      expect(() => validatePlan(wrong)).toThrow('operation/rollback optimizeImage');
    }
  });

  it('rejects a legacy scope that tries to SKIP a Function at another commit', () => {
    const approval = releaseApproval(single(), snapshotOf(), {
      scope: 'functions',
      phases: ['functions'],
    });
    delete approval.hostingMode;
    expect(() => validatePlan(approval)).toThrow();
  });

  it('rejects phases out of canonical order, expired approvals and widened targets', () => {
    const s = snapshotOf();
    const p = plan({
      snapshot: (() => {
        s.rules.firestore.hash = 'x';
        return s;
      })(),
      analysis: analysisOf({ changed: ['protectedImages'], paths: ['src/a.ts'] }),
    });
    const ok = releaseApproval(p, s);
    expect(() => validatePlan(ok)).not.toThrow();
    expect(() => validatePlan({ ...ok, phases: ['hosting', 'functions', 'firestore'] })).toThrow(
      /phases/
    );
    expect(() =>
      validatePlan({ ...ok, expiresAt: new Date(Date.now() - 1).toISOString() })
    ).toThrow(/expired/);
    expect(() =>
      validatePlan({ ...ok, functionTargets: ['protectedImages', 'optimizeImage'] })
    ).toThrow();
  });

  it('accepts only canonical LIVE index creation and never TEST-only', () => {
    const s = snapshotOf();
    s.indexes.shift();
    const p = plan({ snapshot: s });
    const approval = releaseApproval(p, s);
    expect(() => validatePlan(approval)).not.toThrow();
    const test = { ...approval, indexDelta: [canonicalIndex(testOnlyIndex)] };
    expect(() => validatePlan(test)).toThrow(/index delta/);
    const deleteUnconfirmed = { ...approval, indexDeletes: [s.indexes[0].name] };
    expect(() => validatePlan(deleteUnconfirmed)).toThrow(/index delta/);
  });

  it('lets every gate, including the Functions child, accept only the approved index change', () => {
    const s = snapshotOf();
    const removed = s.indexes.shift();
    const approval = releaseApproval(plan({ snapshot: s }), s);
    const created = { ...removed, name: removed.name.replace(/i0$/, 'created') };
    const live = [...s.indexes, created];
    expect(approvedIndexSet(approval, s.indexes, {})).toBe(true); // before the phase
    expect(approvedIndexSet(approval, live, {})).toBe(true); // child: no report
    expect(approvedIndexSet(approval, live, { createdIndexes: [created.name] })).toBe(true);
    expect(approvedIndexSet(approval, live, { createdIndexes: ['other'] })).toBe(false);
    const foreign = { ...s.indexes[0], name: s.indexes[0].name + 'x' };
    expect(approvedIndexSet(approval, [...live, foreign], {})).toBe(false);
    expect(approvedIndexSet(approval, live.slice(1), {})).toBe(false); // unconfirmed removal
  });

  it('lets the Functions guard accept exactly the approved targets, never a widened plan', () => {
    const s = snapshotOf();
    const approval = releaseApproval(single(), s);
    const policy = makePolicy(approval, async () => ({}));
    const current = new Map(
      ids.map((id) => [
        nameOf(id),
        {
          name: nameOf(id),
          environment: 'GEN_2',
          state: 'ACTIVE',
          serviceConfig: {
            service: serviceOf(id),
            revision: approval.baseline.functions[id].revision,
            serviceAccountEmail: manifest.runtime,
          },
          buildConfig: { serviceAccount: manifest.builder },
        },
      ])
    );
    const target = new Map([[nameOf('protectedImages'), 'update']]);
    expect(() => policy.plan({}, target, current)).not.toThrow();
    const widened = new Map([...target, [nameOf('optimizeImage'), 'update']]);
    expect(() => policy.plan({}, widened, current)).toThrow(/expanded or incomplete plan/);
    expect(() => policy.plan({}, new Map(), current)).toThrow(/expanded or incomplete plan/);
    expect(() => policy.endpoint(endpointOf('optimizeImage'), 'update')).toThrow(/unapproved plan/);
  });
});

function endpointOf(id: string) {
  return {
    id,
    platform: 'gcfv2',
    project,
    region: 'us-central1',
    codebase: 'default',
    serviceAccount: manifest.runtime,
  };
}
