// @vitest-environment node
// CA-OPS-01: end-to-end runner scenarios against an emulated Production. The generated approval
// bundle is checked by the real Deploy Guard readApproval and validatePlan.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import manifest from '../../scripts/productionIdentity.json';
import { main, parseArgs, withinOriginal } from '../../scripts/productionDeploy.mjs';
import { readApproval, validatePlan } from '../../scripts/productionRelease.mjs';
import {
  confirmOwner,
  findRelease,
  journalState,
  readJournal,
} from '../../scripts/release/releaseApproval.mjs';
import { canonicalIndex } from '../../scripts/release/releasePlanner.mjs';
import {
  CA_PERF_02,
  NEW,
  OLD,
  REPOSITORY_TRANSITION,
  analysisOf,
  pinTransition,
  snapshotOf,
} from './productionDeployFixtures';

// No transition is pinned in the repository; the scenarios below run the ca-perf-02 one.
beforeEach(() => pinTransition(CA_PERF_02));
afterEach(() => pinTransition(REPOSITORY_TRANSITION));

const project = manifest.project;
const ids = Object.keys(manifest.functions);
const runtime = manifest.runtime;
const builderEmail = manifest.builder.split('/').at(-1)!;
const agents: Array<[string, string]> = [
  ['cloudfunctions', 'gcf-admin-robot'],
  ['cloudbuild', 'gcp-sa-cloudbuild'],
  ['eventarc', 'gcp-sa-eventarc'],
  ['pubsub', 'gcp-sa-pubsub'],
  ['cloudscheduler', 'gcp-sa-cloudscheduler'],
  ['run', 'serverless-robot-prod'],
];
const grant = (role: string, email: string) => ({ role, members: ['serviceAccount:' + email] });
const policy = {
  etag: 'etag-1',
  bindings: [
    ...manifest.bindings.runtime.project.map((r) => grant(r, runtime)),
    ...manifest.bindings.builder.project.map((r) => grant(r, builderEmail)),
    ...agents.map(([svc, host]) =>
      grant(
        'roles/' + svc + '.serviceAgent',
        `service-${manifest.number}@${host}.iam.gserviceaccount.com`
      )
    ),
    grant('roles/storage.objectUser', runtime),
    grant('roles/storage.objectViewer', builderEmail),
    grant('roles/artifactregistry.writer', builderEmail),
    grant('roles/secretmanager.secretAccessor', runtime),
  ],
};

type Prod = ReturnType<typeof snapshotOf> & { traffic: Record<string, string | null> };

function harness(
  opts: { changed?: string[]; paths?: string[]; prod?: Prod; clock?: { t: number } } = {}
) {
  const home = mkdtempSync(join(tmpdir(), 'ca-ops-01-'));
  const prod: Prod =
    opts.prod ?? Object.assign(snapshotOf(), { traffic: {} as Record<string, string | null> });
  const clock = opts.clock ?? { t: Date.now() };
  const lines: string[] = [];
  const approvals: any[] = [];
  const writes: string[] = [];
  let failAt: string | null = null;
  let publication: boolean | null = false;
  let logEntries: any[] = [];
  let logCalls = 0;
  const reader = {
    principal: 'owner@example.com',
    projectPolicy: async () => ({ ...policy, etag: prod.projectIamEtag }),
    testActAs: async () => true,
    get: async (service: string, path: string) => {
      if (service === 'firebaserules') return { name: path.slice(3) };
      if (service === 'run' && path.includes('/revisions/'))
        return {
          name: path.slice(3),
          conditions: [{ type: 'Ready', state: 'CONDITION_SUCCEEDED' }],
        };
      if (service === 'run') {
        const id = ids.find((x) => path.endsWith('/services/' + x.toLowerCase()))!;
        const pinned = prod.traffic[id];
        const revision = pinned ?? prod.functions[id].revision;
        return {
          name: path.slice(3),
          etag: '"svc-etag"',
          template: { containers: [{ image: 'gcf-artifacts/' + id.toLowerCase() }] },
          traffic: pinned
            ? [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION', revision: pinned, percent: 100 }]
            : [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST', percent: 100 }],
          trafficStatuses: [{ revision, percent: 100 }],
        };
      }
      if (service === 'iam' && path.includes('denypolicies')) return { policies: [] };
      if (path.includes('/documents/')) {
        if (publication === null) throw new Error('NOT_FOUND');
        return { fields: { enabled: { booleanValue: publication } } };
      }
      if (service === 'firestore') return { indexes: prod.indexes };
      return policy;
    },
  };
  const writer = {
    post: async (service: string, path: string, body: any) => {
      writes.push('POST ' + service + ' ' + path);
      // First query of a window is the pre-release baseline; later ones are the observation.
      if (service === 'logging') return { entries: logCalls++ > 0 ? logEntries : [] };
      const group = path.split('/collectionGroups/')[1].split('/')[0];
      prod.indexes.push({
        ...canonicalIndex({ collectionGroup: group, ...body }),
        name: `projects/${project}/databases/(default)/collectionGroups/${group}/indexes/new${prod.indexes.length}`,
        state: 'READY',
      });
      return {};
    },
    patch: async (service: string, path: string, body: any) => {
      writes.push('PATCH ' + service + ' ' + path);
      if (service === 'run') {
        const id = ids.find((x) => path.endsWith('/services/' + x.toLowerCase()))!;
        // Run v2 replaces the whole Service: a partial body would wipe the template.
        if (!body.template || body.etag !== '"svc-etag"') throw new Error('partial Service PATCH');
        const t = body.traffic[0];
        prod.traffic[id] = t.revision ?? null;
        prod.functions[id].allTrafficOnLatestRevision = !t.revision;
      }
      if (service === 'firebaserules') {
        const key = path.includes('cloud.firestore') ? 'firestore' : 'storage';
        prod.rules[key] = { ruleset: body.release.rulesetName, hash: 'restored' };
      }
      return {};
    },
    delete: async (service: string, path: string) => {
      writes.push('DELETE ' + service + ' ' + path);
      prod.indexes = prod.indexes.filter((i: any) => 'v1/' + i.name !== path);
      return {};
    },
  };
  const applyRelease = (approval: any) => {
    for (const id of approval.functionTargets) {
      prod.functions[id] = {
        ...(prod.functions[id] ?? snapshotOf().functions[id]),
        revision: id.toLowerCase().slice(0, 50) + '-00002-new',
        sha: approval.sha,
      };
    }
  };
  const runRelease = vi.fn(async (key: string, options: any) => {
    if (key !== 'release:prod') return { exitCode: 0, verified: true, legacy: key };
    const approval = readApproval(options.env); // real guard: digests, evidence binding
    validatePlan(approval, clock.t); // real guard: plan contract
    approvals.push(approval);
    const report: any = { completed: ['preflight'], status: 'DEPLOYED_AND_VERIFIED' };
    for (const phase of approval.phases) {
      if (phase === failAt) {
        options.onEvent({ type: 'phase-start', phase });
        return {
          exitCode: 1,
          verified: false,
          report: {
            ...report,
            status: 'PARTIAL_DEPLOYMENT',
            failedPhase: phase,
            reason: 'simulated',
          },
        };
      }
      if (phase === 'indexes') await options.production.applyIndexes(approval, reader, report);
      if (phase === 'functions') applyRelease(approval);
      if (phase === 'hosting') {
        const build =
          approval.hostingMode === 'sync'
            ? approval.hostingBuild
            : {
                ...prod.hosting.builds[project],
                commitSha: approval.sha,
                buildTimestamp: '2026-12-19T00:00:00.000Z',
              };
        prod.hosting.builds = { [project]: build, carveacademy: build };
        prod.hosting.versions = { [project]: 'c'.repeat(16), carveacademy: 'd'.repeat(16) };
      }
      if (phase === 'firestore' || phase === 'storage')
        prod.rules[phase] = {
          ruleset: `projects/${project}/rulesets/${phase}2`,
          hash: snapshotOf().rules[phase].hash,
        };
      report.completed.push(phase);
      options.onEvent({ type: 'phase-verified', phase });
    }
    return { exitCode: 0, verified: true, report };
  });
  const confirm = vi.fn(async ({ phrases }: { phrases: string[] }) => ({
    phrases,
    confirmedAt: new Date(clock.t).toISOString(),
    channel: 'injected',
  }));
  const spawn = vi.fn((command: string) => {
    const m = command.match(/hosting:clone (\S+):@(\S+) /);
    if (m) prod.hosting.versions[m[1]] = m[2];
    return { status: 0 };
  });
  let analysis = analysisOf({ changed: opts.changed ?? [], paths: opts.paths ?? [] });
  const deps: any = {
    env: {},
    log: (l: string) => lines.push(l),
    error: (l: string) => lines.push(l),
    reader: async () => reader,
    writer: () => writer,
    checkout: () => ({
      gitHead: NEW,
      gitStatus: '',
      origin: 'https://github.com/Frik580/SkiAcademy_DB.git',
    }),
    readFile: (path: string) => readFileSync(path),
    runRelease,
    confirm,
    spawn,
    fetchImpl: async (url: string) => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      json: async () =>
        url.includes('carveacademy')
          ? prod.hosting.builds.carveacademy
          : prod.hosting.builds[project],
    }),
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.t += ms;
    },
    collectSnapshot: async () => structuredClone(prod),
    candidateReviewOptions: {
      ci: () => ({ ok: true, detail: '10 check run(s), 0 not successful', runs: [] }),
      onMain: () => ({ ok: true, detail: 'on origin/main' }),
    },
    get analysis() {
      return analysis;
    },
  };
  const run = (...argv: string[]) => main([...argv, '--release-home', home], deps);
  return {
    home,
    prod,
    clock,
    lines,
    approvals,
    writes,
    deps,
    run,
    runRelease,
    confirm,
    spawn,
    failAt: (phase: string | null) => (failAt = phase),
    setPublication: (value: boolean | null) => (publication = value),
    setAnalysis: (a: any) => (analysis = a),
    setLogs: (entries: any[]) => (logEntries = entries),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

describe('CA-OPS-01 runner', () => {
  it('parses the command surface and refuses ambiguous flags', () => {
    expect(parseArgs(['functions', '--function', 'a,b']).functions).toEqual(['a', 'b']);
    expect(() => parseArgs(['release', '--function', 'a'])).toThrow(/only valid/);
    expect(() => parseArgs(['nope'])).toThrow(/unknown command/);
    expect(() => parseArgs(['release', '--observe', '-1'])).toThrow(/minutes/);
  });

  it('deploys nothing and asks nothing when Production is equivalent', async () => {
    const h = harness();
    const result = await h.run('release');
    expect(result.status).toBe('NO_CHANGES');
    expect(h.runRelease).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    h.cleanup();
  });

  it('releases a single changed Function with one confirmation and a guard-valid bundle', async () => {
    const h = harness({
      changed: ['protectedImages'],
      paths: ['functions/src/security/protectedImagesHttp.ts'],
    });
    const result = await h.run('release', '--observe', '1');
    expect(result.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.confirm.mock.calls[0][0].phrases).toEqual(['DEPLOY']);
    const approval = h.approvals[0];
    expect(approval.scope).toBe('release');
    expect(approval.functionTargets).toEqual(['protectedImages']);
    expect(Object.keys(approval.evidence).sort()).toEqual([
      'candidateReview',
      'compatibility',
      'iam',
      'isolation',
      'rollback',
      'transitionOrder',
    ]);
    expect(approval.evidence.iam.method).toBe('automated-iam-check');
    expect(Date.parse(approval.expiresAt) - Date.parse(approval.issuedAt)).toBe(3600000);
    const state = journalState(readJournal(findRelease(h.home)!.dir));
    expect(state.result.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.prod.functions.optimizeImage.sha).toBe(OLD); // mixed SHAs after release
    h.cleanup();
  });

  it('releases Hosting only', async () => {
    const h = harness({ paths: ['src/App.tsx'] });
    const result = await h.run('release', '--observe', '0');
    expect(result.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.approvals[0].phases).toEqual(['hosting']);
    expect(h.approvals[0].hostingMode).toBe('deploy');
    expect(h.approvals[0].evidence.iam).toBeUndefined();
    h.cleanup();
  });

  it('creates a missing LIVE index before Functions and waits for READY', async () => {
    const h = harness({ changed: ['protectedImages'] });
    const removed = h.prod.indexes.shift();
    const result = await h.run('release', '--observe', '0');
    expect(result.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.approvals[0].phases).toEqual(['indexes', 'functions']);
    expect(h.writes.filter((w) => w.startsWith('POST firestore'))).toHaveLength(1);
    expect(
      h.prod.indexes.some(
        (i: any) => i.collectionGroup === removed.collectionGroup && i.name.includes('/new')
      )
    ).toBe(true);
    h.cleanup();
  });

  it('adds the two pinned Functions only through the transition, then releases the rest', async () => {
    const h = harness({ changed: ['syncClientCourseSignal'] });
    const added = ['scheduledReconcilePublicHome', 'syncPublicHomeInstructorRating'];
    for (const id of added) delete h.prod.functions[id];
    expect((await h.run('release')).status).toBe('BLOCKED');
    const command = ['functions', '--transition', 'ca-perf-02', '--observe', '0'];
    for (const value of [true, null]) {
      h.setPublication(value);
      await expect(h.run(...command)).rejects.toThrow();
    }
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.runRelease).not.toHaveBeenCalled();

    h.setPublication(false);
    expect((await h.run(...command)).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.confirm.mock.calls[0][0].phrases).toEqual(['DEPLOY', 'CREATE 2 FUNCTIONS ca-perf-02']);
    expect([...h.approvals[0].functionTargets].sort()).toEqual(added);
    expect(h.approvals[0].evidence.newFunctionsRollback.status).toBe('PASS');
    expect(h.prod.functions.syncClientCourseSignal.sha).toBe(OLD);

    expect((await h.run(...command)).status).toBe('BLOCKED');
    expect((await h.run('release', '--observe', '0')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.approvals[1].functionTargets).toEqual(['syncClientCourseSignal']);
    h.cleanup();
  });

  it('repeats an interrupted transition from zero and refuses one that is half done', async () => {
    const h = harness();
    const added = ['scheduledReconcilePublicHome', 'syncPublicHomeInstructorRating'];
    const [first] = added;
    const saved = h.prod.functions[first];
    for (const id of added) delete h.prod.functions[id];
    h.failAt('functions');
    const result = await h.run('functions', '--transition', 'ca-perf-02', '--observe', '0');
    expect(result.status).toBe('PARTIAL_DEPLOYMENT');
    h.failAt(null);
    h.prod.functions[first] = { ...saved, sha: NEW };
    expect((await h.run('complete')).status).toBe('BLOCKED');
    delete h.prod.functions[first];
    expect((await h.run('complete', '--observe', '0')).status).toBe('DEPLOYED_AND_VERIFIED');
    h.cleanup();
  });

  it('refuses a BLOCKED plan without asking or deploying', async () => {
    const h = harness();
    h.prod.functions.removedFunction = { ...h.prod.functions.protectedImages };
    const result = await h.run('release');
    expect(result.status).toBe('BLOCKED');
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.runRelease).not.toHaveBeenCalled();
    h.cleanup();
  });

  it('journals a partial failure and completes only the remaining phase with the same confirmation', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    h.failAt('hosting');
    const first = await h.run('release');
    expect(first.status).toBe('PARTIAL_DEPLOYMENT');
    h.failAt(null);
    const second = await h.run('complete', '--observe', '0');
    expect(second.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.confirm).toHaveBeenCalledTimes(1); // reused, not asked again
    expect(h.approvals[1].phases).toEqual(['hosting']);
    expect(h.approvals[1].confirmation.reusedFrom).toBeTruthy();
    expect(h.approvals[1].expiresAt).toBe(h.approvals[0].expiresAt);
    h.cleanup();
  });

  it('asks again when the interrupted approval expired', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    h.failAt('hosting');
    await h.run('release');
    h.failAt(null);
    h.clock.t += 2 * 3600000;
    const second = await h.run('complete', '--observe', '0');
    expect(second.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.confirm).toHaveBeenCalledTimes(2);
    expect(h.approvals[1].confirmation.reusedFrom).toBeUndefined();
    h.cleanup();
  });

  it('stops completion on drift outside the release', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    h.failAt('hosting');
    await h.run('release');
    h.prod.functions.optimizeImage.revision = 'optimizeimage-00009-zzz'; // someone else deployed
    const second = await h.run('complete');
    expect(second.status).toBe('DRIFT');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('refuses when Production IAM changes between snapshot and evidence', async () => {
    const h = harness({ changed: ['protectedImages'] });
    h.deps.collectSnapshot = async () => ({ ...structuredClone(h.prod), projectIamEtag: 'other' });
    await expect(h.run('release')).rejects.toThrow(/IAM changed/);
    expect(h.runRelease).not.toHaveBeenCalled();
    h.cleanup();
  });

  it('rolls back Hosting and Functions with readback evidence, then requires releasing pins', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    await h.run('release', '--observe', '0');
    const base = h.approvals[0].baseline;
    const result = await h.run('rollback');
    expect(result.status).toBe('ROLLBACK_VERIFIED');
    expect(h.spawn.mock.calls.map((c) => c[0])).toEqual([
      `firebase hosting:clone ${project}:@${base.hosting[project]} ${project}:live --project ${project}`,
      `firebase hosting:clone carveacademy:@${base.hosting.carveacademy} carveacademy:live --project ${project}`,
    ]);
    expect(h.prod.traffic.protectedImages).toBe(base.functions.protectedImages.revision);
    expect(h.confirm.mock.calls.at(-1)[0].phrases).toEqual(['ROLLBACK']);
    // A pinned Function blocks the next release until the pin is released explicitly.
    const blocked = await h.run('release');
    expect(blocked.status).toBe('BLOCKED');
    const unpin = await h.run('rollback', '--release-pins');
    expect(unpin.status).toBe('ROLLBACK_VERIFIED');
    expect(h.prod.functions.protectedImages.allTrafficOnLatestRevision).toBe(true);
    h.cleanup();
  });

  it('rolls back a completed continuation chain to the first baseline', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    h.failAt('hosting');
    await h.run('release');
    h.failAt(null);
    await h.run('complete', '--observe', '0');
    const first = findRelease(h.home)!;
    const continued = journalState(readJournal(first.dir)).approval.approval;
    expect(continued.continuationOf).toBeTruthy(); // `latest` is the continuation
    expect(continued.continuationOf).not.toBe(first.id);
    const base = h.approvals[0].baseline;
    const result = await h.run('rollback');
    expect(result.status).toBe('ROLLBACK_VERIFIED');
    // Hosting came from the continuation, the Function from the original release.
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(h.prod.traffic.protectedImages).toBe(base.functions.protectedImages.revision);
    h.cleanup();
  });

  it('moves `latest` only for approved releases, never for pins or refused confirmations', async () => {
    const h = harness({ changed: ['protectedImages'] });
    await h.run('release', '--observe', '0');
    const released = findRelease(h.home)!.id;
    await h.run('rollback');
    await h.run('rollback', '--release-pins');
    expect(findRelease(h.home)!.id).toBe(released);
    h.prod.functions.protectedImages.revision = 'protectedimages-00007-x'; // new change to plan
    h.prod.functions.protectedImages.sha = OLD;
    h.deps.confirm = async () => {
      throw new Error('not given');
    };
    await expect(h.run('release')).rejects.toThrow(/not given/);
    expect(findRelease(h.home)!.id).toBe(released);
    h.cleanup();
  });

  it('replaces a release lock left by a process that no longer exists', async () => {
    const h = harness();
    mkdirSync(h.home, { recursive: true });
    writeFileSync(join(h.home, 'release.lock'), '999999999');
    expect((await h.run('release')).status).toBe('NO_CHANGES');
    expect(existsSync(join(h.home, 'release.lock'))).toBe(false);
    writeFileSync(join(h.home, 'release.lock'), String(process.pid)); // a live holder
    await expect(h.run('release')).rejects.toThrow(/holds/);
    h.cleanup();
  });

  it('does not report a rollback as verified without readback', async () => {
    const h = harness({ changed: ['protectedImages'] });
    await h.run('release', '--observe', '0');
    h.deps.writer = () => ({
      patch: async () => ({}),
      post: async () => ({}),
      delete: async () => ({}),
    });
    const result = await h.run('rollback');
    expect(result.status).toBe('ROLLBACK_INCOMPLETE');
    h.cleanup();
  });

  it('fails the observation window on a new error signature', async () => {
    const h = harness({ changed: ['protectedImages'] });
    h.setLogs([
      { resource: { labels: { service_name: 'protectedimages' } }, textPayload: 'TypeError: boom' },
    ]);
    const result = await h.run('release', '--observe', '2');
    expect(result.status).toBe('OBSERVATION_FAILED');
    h.cleanup();
  });

  it('keeps the legacy external-approval path when CARVE_PRODUCTION_APPROVAL is set', async () => {
    const h = harness();
    h.deps.env = { CARVE_PRODUCTION_APPROVAL: 'x', CARVE_APPROVAL_SHA256: 'y' };
    expect((await h.run('release')).legacy).toBe('hosting:prod');
    expect((await h.run('functions')).legacy).toBe('functions:prod');
    expect((await h.run('complete')).legacy).toBe('completion:prod');
    await expect(h.run('rollback')).rejects.toThrow(/no legacy/);
    h.cleanup();
  });

  it('never lets an agent or a non-interactive process confirm', async () => {
    const tty = { isTTY: true } as any;
    await expect(
      confirmOwner({ phrases: ['DEPLOY'], env: { CLAUDECODE: '1' }, input: tty, output: tty })
    ).rejects.toThrow(/automated/);
    await expect(
      confirmOwner({ phrases: ['DEPLOY'], env: {}, input: {} as any, output: tty })
    ).rejects.toThrow(/interactive/);
    await expect(confirmOwner({ phrases: ['DEPLOY'], ask: async () => 'deploy' })).rejects.toThrow(
      /not given/
    );
    const h = harness({ changed: ['protectedImages'] });
    h.deps.confirm = (o: any) => confirmOwner({ ...o, env: { CI: 'true' } });
    await expect(h.run('release')).rejects.toThrow(/automated/);
    expect(h.runRelease).not.toHaveBeenCalled();
    h.cleanup();
  });

  it('treats a remaining plan larger than the confirmed one as a new decision', () => {
    const base = {
      phases: ['functions'],
      confirmations: ['DEPLOY'],
      components: { functions: { targets: ['a'] }, indexes: { create: [], delete: [] } },
    };
    expect(withinOriginal(base, base)).toBe(true);
    expect(
      withinOriginal(
        { ...base, components: { ...base.components, functions: { targets: ['a', 'b'] } } },
        base
      )
    ).toBe(false);
    expect(withinOriginal({ ...base, phases: ['functions', 'firestore'] }, base)).toBe(false);
    expect(withinOriginal({ ...base, confirmations: ['DEPLOY', 'MIGRATION'] }, base)).toBe(false);
  });
});
