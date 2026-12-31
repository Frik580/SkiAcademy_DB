// @vitest-environment node
// CA-OPS-01: end-to-end runner scenarios against an emulated Production. The generated approval
// bundle is checked by the real Deploy Guard readApproval and validatePlan.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import manifest from '../../scripts/productionIdentity.json';
import { main, parseArgs, withinOriginal } from '../../scripts/productionDeploy.mjs';
import { readApproval, validatePlan } from '../../scripts/productionRelease.mjs';
import {
  confirmOwner,
  findRelease,
  appendJournal,
  journalState,
  readJournal,
  releaseCondition,
} from '../../scripts/release/releaseApproval.mjs';
import { gitOnMain } from '../../scripts/release/releaseEvidence.mjs';
import { canonicalIndex } from '../../scripts/release/releasePlanner.mjs';
import {
  CA_PERF_02,
  NEW,
  OLD,
  REPOSITORY_TRANSITION,
  analysisOf,
  pinTransition,
  snapshotOf,
  webEnvironment,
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
  let refused: string[] = [];
  let publication: boolean | null = false;
  let logEntries: any[] = [];
  let logCalls = 0;
  let logFailure: ((call: number) => Error | null) | null = null;
  let logAttempts = 0;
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
      if (service === 'logging') {
        const failure = logFailure?.(++logAttempts);
        if (failure) throw failure;
        return { entries: logCalls++ > 0 ? logEntries : [] };
      }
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
      // Cloud Run refused the revision: only the label of the Function has changed.
      if (refused.includes(id)) {
        prod.functions[id].labelSha = approval.sha;
        continue;
      }
      prod.functions[id] = {
        ...(prod.functions[id] ?? snapshotOf().functions[id]),
        revision: id.toLowerCase().slice(0, 50) + '-00002-new',
        sha: approval.sha,
        labelSha: approval.sha,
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
        if (refused.length) applyRelease(approval);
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
    hostingEnvironment: async () => webEnvironment(),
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
    liveGate: vi.fn(async () => undefined),
    random: () => 0.5,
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
    refuseUpdates: (list: string[]) => (refused = list),
    setPublication: (value: boolean | null) => (publication = value),
    setAnalysis: (a: any) => (analysis = a),
    setLogs: (entries: any[]) => (logEntries = entries),
    // A fresh process: the next logging query is a pre-release baseline again.
    failLogs: (fn: ((call: number) => Error | null) | null) => {
      logFailure = fn;
      logCalls = 0;
    },
    logAttempts: () => logAttempts,
    journal: () => readJournal(findRelease(home)!.dir),
    result: () => journalState(readJournal(findRelease(home)!.dir)).result,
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
    const result = await h.run('release', '--observe', '1');
    expect(result.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.approvals[0].phases).toEqual(['hosting']);
    expect(h.approvals[0].hostingMode).toBe('deploy');
    expect(h.approvals[0].evidence.iam).toBeUndefined();
    h.cleanup();
  });

  it('creates a missing LIVE index before Functions and waits for READY', async () => {
    const h = harness({ changed: ['protectedImages'] });
    const removed = h.prod.indexes.shift();
    const result = await h.run('release', '--observe', '1');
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
    const command = ['functions', '--transition', 'ca-perf-02', '--observe', '1'];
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
    expect((await h.run('release', '--observe', '1')).status).toBe('DEPLOYED_AND_VERIFIED');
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
    const result = await h.run('functions', '--transition', 'ca-perf-02', '--observe', '1');
    expect(result.status).toBe('PARTIAL_DEPLOYMENT');
    h.failAt(null);
    h.prod.functions[first] = { ...saved, sha: NEW };
    expect((await h.run('complete')).status).toBe('BLOCKED');
    delete h.prod.functions[first];
    expect((await h.run('complete', '--observe', '1')).status).toBe('DEPLOYED_AND_VERIFIED');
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
    const second = await h.run('complete', '--observe', '1');
    expect(second.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.confirm).toHaveBeenCalledTimes(1); // reused, not asked again
    expect(h.approvals[1].phases).toEqual(['hosting']);
    expect(h.approvals[1].confirmation.reusedFrom).toBeTruthy();
    expect(h.approvals[1].expiresAt).toBe(h.approvals[0].expiresAt);
    h.cleanup();
  });

  it('completes the Functions whose update Cloud Run refused, though their label is new', async () => {
    // Production, 26.12.2026: 10 of 67 updates hit the write quota and complete skipped them.
    const left = ['deliverDomainOutboxOnCreate', 'syncClientActivitySignal'];
    const changed = [...left, 'protectedImages'];
    const h = harness({ changed, paths: ['src/App.tsx'] });
    h.failAt('functions');
    h.refuseUpdates(left);
    expect((await h.run('release')).status).toBe('PARTIAL_DEPLOYMENT');
    expect(h.prod.functions.protectedImages.sha).toBe(NEW);
    for (const id of left) expect(h.prod.functions[id]).toMatchObject({ sha: OLD, labelSha: NEW });
    h.failAt(null);
    h.refuseUpdates([]);
    const second = await h.run('complete', '--observe', '1');
    expect(second.status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.approvals[1].phases).toEqual(['functions', 'hosting']);
    expect(h.approvals[1].functionTargets.sort()).toEqual(left);
    expect(h.approvals[1].baseline.functions[left[0]]).toMatchObject({ sha: OLD, labelSha: NEW });
    for (const id of changed) expect(h.prod.functions[id].sha).toBe(NEW);
    h.cleanup();
  });

  it('asks again when the interrupted approval expired', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    h.failAt('hosting');
    await h.run('release');
    h.failAt(null);
    h.clock.t += 2 * 3600000;
    const second = await h.run('complete', '--observe', '1');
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
    await h.run('release', '--observe', '1');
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
    await h.run('complete', '--observe', '1');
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
    await h.run('release', '--observe', '1');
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
    await h.run('release', '--observe', '1');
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

// What firebase-tools throws when the quota of its own project is spent.
const maskedQuotaError = () =>
  Object.assign(new Error('An Internal error has occurred. Please try again in a few minutes.'), {
    status: 500,
    original: Object.assign(new Error('Quota exceeded'), {
      status: 429,
      context: {
        response: { statusCode: 429 },
        body: { error: { status: 'RESOURCE_EXHAUSTED' } },
      },
    }),
  });
const apiError = (apiStatus: number, extra = {}) =>
  Object.assign(new Error('Cloud Logging HTTP ' + apiStatus), { apiStatus, ...extra });
const locked = (home: string) => existsSync(join(home, 'release.lock'));
const boom = {
  resource: { labels: { service_name: 'protectedimages' } },
  textPayload: 'TypeError: boom for ivan@example.com',
};

describe('CA-OPS-02 local environment before the confirmation', () => {
  const FN = {
    changed: ['protectedImages'],
    paths: ['functions/src/security/protectedImagesHttp.ts'],
  };
  const CLIENT = { paths: ['src/App.tsx'] };
  const missing = async () => ({ VITE_PUBLIC_HOME_READ_MODEL: 'true' });
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]
    );

  it.each(['release', 'hosting', 'full'])(
    'stops %s before DEPLOY when the Hosting config is missing',
    async (command) => {
      const h = harness(CLIENT);
      h.deps.hostingEnvironment = missing;
      const result = await h.run(command);
      expect(result).toMatchObject({ status: 'BLOCKED', exitCode: 3 });
      expect(h.lines.join('\n')).toContain(
        'BLOCKED HOSTING_ENVIRONMENT: VITE_FIREBASE_APP_ID is missing'
      );
      expect(h.lines.join('\n')).toContain('.env.production.local');
      expect(h.lines.join('\n')).toContain('npx firebase apps:sdkconfig'); // no global CLI needed
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.runRelease).not.toHaveBeenCalled();
      expect(h.writes).toEqual([]);
      expect(findRelease(h.home)).toBeNull(); // no journal of a release that never started
      h.cleanup();
    }
  );

  it('releases with a correct Hosting config', async () => {
    const h = harness(CLIENT);
    expect((await h.run('release', '--observe', '1')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.confirm).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('does not need the Hosting config for a release without Hosting', async () => {
    for (const command of ['functions', 'release']) {
      const h = harness(FN);
      h.deps.hostingEnvironment = missing;
      const result = await h.run(command, '--observe', '1');
      expect(result.status).toBe('DEPLOYED_AND_VERIFIED');
      expect(h.approvals[0].phases).toEqual(['functions']);
      h.cleanup();
    }
    const h = harness();
    h.deps.hostingEnvironment = missing;
    h.prod.rules.firestore.hash = 'other';
    expect((await h.run('rules', '--observe', '1')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.approvals[0].phases).toEqual(['firestore']);
    h.cleanup();
  });

  it('reports NO_CHANGES whatever the environment is', async () => {
    const h = harness();
    h.deps.hostingEnvironment = missing;
    h.deps.env = { GCLOUD_PROJECT: 'other' };
    expect((await h.run('release')).status).toBe('NO_CHANGES');
    h.cleanup();
  });

  it.each([
    ['plan'],
    ['plan', '--json'],
    ['release'],
    ['full'],
    ['hosting'],
    ['functions'],
    ['rules'],
    ['indexes'],
    ['complete'],
    ['rollback'],
    ['rollback', '--release-pins'],
    ['retire', '--transition', 'ca-arch-01'],
  ])('sends nothing from %s %s when TLS verification is off', async (...argv) => {
    const h = harness(CLIENT);
    const network = vi.fn(async () => {
      throw new Error('network used');
    });
    Object.assign(h.deps, {
      env: { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
      reader: network,
      writer: network,
      collectSnapshot: network,
      fetchImpl: network,
    });
    const result = await h.run(...argv.filter(Boolean));
    expect(result).toEqual({ exitCode: 3, status: 'BLOCKED' });
    expect(network).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.runRelease).not.toHaveBeenCalled();
    expect(h.lines.join('\n')).toContain('Unset it, or open a new terminal');
    expect(files(h.home)).toEqual([]); // no plan, no journal, no lock
    h.cleanup();
  });

  it('stops an external approval too, and accepts TLS verification that is on', async () => {
    const h = harness();
    h.deps.env = { NODE_TLS_REJECT_UNAUTHORIZED: '0', CARVE_PRODUCTION_APPROVAL: 'bundle.json' };
    expect((await h.run('release')).status).toBe('BLOCKED');
    expect(h.runRelease).not.toHaveBeenCalled();
    h.deps.env = { NODE_TLS_REJECT_UNAUTHORIZED: '1' };
    expect((await h.run('release')).status).toBe('NO_CHANGES');
    h.cleanup();
  });

  it('blocks every release on a shell variable that the guard would refuse', async () => {
    const h = harness(FN);
    h.deps.env = { GCLOUD_PROJECT: 'ski-school-staging' };
    const result = await h.run('functions');
    expect(result.status).toBe('BLOCKED');
    expect(h.lines.join('\n')).toContain(
      'BLOCKED RELEASE_ENVIRONMENT: ambiguous project GCLOUD_PROJECT'
    );
    expect(h.lines.join('\n')).toContain('Unset the shell variables');
    expect(h.confirm).not.toHaveBeenCalled();
    h.cleanup();
  });

  it.each([[[]], [['--json']]])(
    'plans read-only and never shows a value of the environment %j',
    async (flags) => {
      const h = harness(CLIENT);
      const secret = 'must-not-be-printed';
      h.deps.env = { VITE_FIREBASE_APP_ID: secret, GCLOUD_PROJECT: secret };
      h.deps.hostingEnvironment = async () =>
        Object.fromEntries(Object.keys(webEnvironment()).map((name) => [name, secret]));
      const result = await h.run('plan', ...flags);
      expect(result.exitCode).toBe(3);
      const saved = files(h.home);
      expect(saved).toHaveLength(1); // the saved plan; no journal, no lock
      expect(saved[0]).toMatch(/[\\/]plans[\\/]/);
      const output = h.lines.join('\n') + readFileSync(saved[0], 'utf8');
      expect(output).toContain('VITE_FIREBASE_APP_ID');
      expect(output).not.toContain(secret);
      expect(h.writes).toEqual([]);
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.runRelease).not.toHaveBeenCalled();
      h.cleanup();
    }
  );
});

describe('CA-OPS-01 candidate is on main', () => {
  const git = (failing?: string) => {
    const calls: string[][] = [];
    const run = (_command: string, args: string[]) => {
      calls.push(args);
      return { status: failing && args.includes(failing) ? 1 : 0 };
    };
    return { calls, run };
  };

  it('fetches main through Schannel on Windows only', () => {
    const fetch = ['fetch', '--quiet', 'origin', 'main'];
    for (const [platform, expected] of [
      ['win32', ['-c', 'http.sslBackend=schannel', ...fetch]],
      ['darwin', fetch],
      ['linux', fetch],
    ] as Array<[NodeJS.Platform, string[]]>) {
      const { calls, run } = git();
      expect(gitOnMain('abc', run, platform)).toEqual({ ok: true, detail: 'on origin/main' });
      expect(calls).toEqual([expected, ['merge-base', '--is-ancestor', 'abc', 'origin/main']]);
    }
  });

  it('refuses the candidate when the fetch fails or the commit is not on main', () => {
    const offline = git('fetch');
    expect(gitOnMain('abc', offline.run, 'darwin').ok).toBe(false);
    expect(offline.calls).toHaveLength(1);
    expect(gitOnMain('abc', git('merge-base').run, 'darwin').ok).toBe(false);
  });
});

describe('CA-OPS-01 observation and journal reliability', () => {
  const functionsRelease = () => harness({ changed: ['protectedImages'] });

  it('records a complete result for an ordinary release and frees the lock', async () => {
    const h = functionsRelease();
    expect(await h.run('release')).toMatchObject({ status: 'DEPLOYED_AND_VERIFIED', exitCode: 0 });
    const result = h.result();
    expect(result).toMatchObject({
      sha: NEW,
      phases: { approved: ['functions'], verified: ['functions'] },
      postVerification: 'PASS',
      problems: [],
      observation: { status: 'PASS', observedMinutes: 5, requiredMinutes: 5, retries: 0 },
    });
    expect(result.observation.successfulQueries).toBeGreaterThan(2);
    expect(result.next).toBeUndefined();
    expect(locked(h.home)).toBe(false);
    h.cleanup();
  });

  it('retries the masked 429 of the Firebase CLI quota and still verifies', async () => {
    const h = functionsRelease();
    h.failLogs((call) => (call === 1 ? maskedQuotaError() : null));
    expect((await h.run('release')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.result().observation).toMatchObject({
      retries: 1,
      transientErrors: { 'HTTP 429 RESOURCE_EXHAUSTED': 1 },
    });
    expect(h.lines.join('\n')).toContain('temporary HTTP 429 RESOURCE_EXHAUSTED, retry 1/20');
    h.cleanup();
  });

  it('survives several different temporary failures', async () => {
    const h = functionsRelease();
    const failures = [
      apiError(503),
      Object.assign(new Error('x'), { original: { code: 'ECONNRESET' } }),
    ];
    h.failLogs((call) => failures[call - 2] ?? null);
    expect((await h.run('release')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.result().observation.transientErrors).toEqual({ 'HTTP 503': 1, ECONNRESET: 1 });
    h.cleanup();
  });

  it('ends as OBSERVATION_INCOMPLETE when the budget is spent, and completes without deploying', async () => {
    const h = functionsRelease();
    h.failLogs(() => maskedQuotaError());
    expect(await h.run('release')).toMatchObject({ status: 'OBSERVATION_INCOMPLETE', exitCode: 1 });
    const first = h.result();
    expect(first.reason).toMatch(/Cloud Logging unavailable.*429.*retry budget exhausted/);
    expect(first.observation.retries).toBeLessThanOrEqual(20);
    expect(first.observation.waitedMs).toBeLessThanOrEqual(600000);
    expect(first.next).toMatch(/not a reason to deploy again.*deploy:prod:complete/);
    expect(locked(h.home)).toBe(false);

    // Still no logs: NO_CHANGES alone must not verify the release.
    expect((await h.run('complete')).status).toBe('OBSERVATION_INCOMPLETE');
    h.failLogs(null);
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.result().completedBy).toBe('complete (read-only)');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.writes.every((w) => w.startsWith('POST logging'))).toBe(true);
    // The first outcome stays in the journal.
    expect(
      h
        .journal()
        .filter((e: any) => e.type === 'result')
        .map((e: any) => e.status)
    ).toEqual(['OBSERVATION_INCOMPLETE', 'OBSERVATION_INCOMPLETE', 'DEPLOYED_AND_VERIFIED']);
    h.cleanup();
  });

  it('does not retry a refused request', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(403, { apiReason: 'PERMISSION_DENIED' }));
    expect((await h.run('release')).status).toBe('OBSERVATION_INCOMPLETE');
    expect(h.logAttempts()).toBe(1);
    expect(h.result().reason).toContain('HTTP 403 PERMISSION_DENIED');
    h.cleanup();
  });

  it('keeps a real Production error through completion and redacts it', async () => {
    const h = functionsRelease();
    h.setLogs([boom]);
    expect((await h.run('release')).status).toBe('OBSERVATION_FAILED');
    expect(h.result().observation.newErrors).toEqual([
      'protectedimages | TypeError: boom for [email]',
    ]);
    h.failLogs(null);
    expect((await h.run('complete')).status).toBe('OBSERVATION_FAILED');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('records a failed post-deploy snapshot and recovers from it read-only', async () => {
    const h = functionsRelease();
    const collect = h.deps.collectSnapshot;
    let broken = true;
    h.deps.collectSnapshot = async () => {
      if (broken && h.runRelease.mock.calls.length)
        throw new Error('Missing or incomplete evidence cloudfunctions v2/x (HTTP 503, attempt 1)');
      return collect();
    };
    expect((await h.run('release')).status).toBe('POST_VERIFICATION_INCOMPLETE');
    expect(h.result()).toMatchObject({
      postVerification: 'INCOMPLETE',
      observation: { status: 'NOT RUN' },
    });
    await expect(h.run('complete')).rejects.toThrow(/unavailable: HTTP 503/);
    expect(h.result().status).toBe('POST_VERIFICATION_INCOMPLETE');
    expect(locked(h.home)).toBe(false);
    broken = false;
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('writes an incomplete result for an unexpected exception after the deployment', async () => {
    const h = functionsRelease();
    h.deps.writer = () => {
      throw new Error('client is broken');
    };
    // The index applier is not needed here; only the observation asks for a writer.
    h.deps.production = { applyIndexes: async () => undefined };
    expect((await h.run('release')).status).toBe('OBSERVATION_INCOMPLETE');
    expect(h.result().reason).toBe('client is broken');
    expect(locked(h.home)).toBe(false);
    h.cleanup();
  });

  it('writes a result when the release throws before or during deployment', async () => {
    for (const [started, status] of [
      [false, 'FAILED'],
      [true, 'PARTIAL_DEPLOYMENT'],
    ] as const) {
      const h = functionsRelease();
      h.runRelease.mockImplementationOnce(async (_key: string, options: any) => {
        if (started) options.onEvent({ type: 'phase-start', phase: 'functions' });
        throw new Error('crashed');
      });
      await expect(h.run('release')).rejects.toThrow('crashed');
      expect(h.result()).toMatchObject({ status, reason: 'crashed', sha: NEW });
      expect(locked(h.home)).toBe(false);
      h.cleanup();
    }
  });

  it('never verifies a release whose observation was skipped', async () => {
    const h = functionsRelease();
    expect(await h.run('release', '--observe', '0')).toMatchObject({
      status: 'OBSERVATION_INCOMPLETE',
      exitCode: 1,
    });
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    h.cleanup();
  });

  it('does not deploy the fleet again when a full release lost its observation', async () => {
    const h = harness();
    h.failLogs(() => apiError(429));
    expect((await h.run('full')).status).toBe('OBSERVATION_INCOMPLETE');
    h.failLogs(null);
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('finishes the observation of a transition, which can no longer be planned', async () => {
    const h = harness();
    for (const id of ['scheduledReconcilePublicHome', 'syncPublicHomeInstructorRating'])
      delete h.prod.functions[id];
    h.failLogs(() => apiError(429));
    expect((await h.run('functions', '--transition', 'ca-perf-02')).status).toBe(
      'OBSERVATION_INCOMPLETE'
    );
    h.failLogs(null);
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('does not take a missing build-info for a different build', async () => {
    const h = harness({ paths: ['src/App.tsx'] });
    h.failLogs(() => apiError(429));
    expect((await h.run('release')).status).toBe('OBSERVATION_INCOMPLETE');
    h.failLogs(null);
    const builds = h.prod.hosting.builds;
    h.prod.hosting.builds = { [project]: null, carveacademy: null } as any;
    await expect(h.run('complete')).rejects.toThrow(/snapshot unavailable/);
    expect(h.result().status).toBe('POST_VERIFICATION_INCOMPLETE');
    h.prod.hosting.builds = builds;
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('refuses to finish an observation after drift', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(429));
    await h.run('release');
    h.failLogs(null);
    h.prod.functions.optimizeImage.revision = 'optimizeimage-00009-zzz';
    expect(await h.run('complete')).toMatchObject({ status: 'DRIFT', exitCode: 4 });
    expect(h.result().status).toBe('OBSERVATION_INCOMPLETE');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('detects a killed runner by its journal and finishes it, even after a torn write', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(429));
    await h.run('release');
    h.failLogs(null);
    const { dir } = findRelease(h.home)!;
    const path = join(dir, 'journal.jsonl');
    const kept = h.journal().filter((e: any) => e.type !== 'result');
    writeFileSync(path, kept.map((e: any) => JSON.stringify(e)).join('\n') + '\n{"at":"2026');
    expect(releaseCondition(dir)).toBe('INTERRUPTED');
    await h.run('plan');
    expect(h.lines.join('\n')).toContain('is INTERRUPTED');
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(releaseCondition(dir)).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('repeats the guard check of a phase whose verification was not journaled', async () => {
    const h = functionsRelease();
    h.runRelease.mockImplementationOnce(async (_key: string, options: any) => {
      const approval = readApproval(options.env);
      options.onEvent({ type: 'phase-start', phase: 'functions' });
      h.prod.functions.protectedImages = {
        ...h.prod.functions.protectedImages,
        revision: 'protectedimages-00002-new',
        sha: approval.sha,
      };
      return {
        exitCode: 1,
        verified: false,
        report: { status: 'VERIFICATION_FAILED', reason: 'unreadable', completed: [] },
      };
    });
    expect((await h.run('release')).status).toBe('VERIFICATION_FAILED');
    h.deps.liveGate.mockRejectedValueOnce(new Error('Production guard: wrong image'));
    expect((await h.run('complete')).status).toBe('POST_VERIFICATION_FAILED');
    expect((await h.run('complete')).status).toBe('DEPLOYED_AND_VERIFIED');
    expect(h.deps.liveGate.mock.calls.map((c: any[]) => c[2])).toEqual(['functions', 'functions']);
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('records an interruption by a signal once', async () => {
    const h = functionsRelease();
    let interrupt: (signal: string) => void = () => undefined;
    const off = vi.fn();
    h.deps.onInterrupt = (finish: any) => {
      interrupt = finish;
      return off;
    };
    const sleep = h.deps.sleep;
    const statuses: string[] = [];
    h.deps.sleep = async (ms: number) => {
      if (!statuses.length) {
        interrupt('SIGINT'); // the real handler exits the process right after this
        statuses.push(h.result().status, h.result().reason);
        interrupt('SIGINT');
        expect(h.journal().filter((e: any) => e.type === 'result')).toHaveLength(1);
      }
      return sleep(ms);
    };
    await h.run('release');
    expect(statuses).toEqual(['OBSERVATION_INCOMPLETE', 'interrupted by SIGINT']);
    expect(off).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('separates an unanswered smoke request from a failing site', async () => {
    const h = functionsRelease();
    const fetchImpl = h.deps.fetchImpl;
    h.deps.fetchImpl = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
    };
    expect((await h.run('release')).status).toBe('POST_VERIFICATION_INCOMPLETE');
    let calls = 0;
    h.deps.fetchImpl = async () => {
      calls++;
      return { ok: false, status: 503, headers: { get: () => 'text/html' } };
    };
    expect((await h.run('complete')).status).toBe('POST_VERIFICATION_FAILED');
    expect(calls).toBe(3); // one per origin: an HTTP answer is never retried
    h.deps.fetchImpl = fetchImpl;
    h.cleanup();
  });

  it('records a manual acceptance beside the journal, only on owner confirmation', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(429));
    await h.run('release');
    const { id, dir } = findRelease(h.home)!;
    const before = readFileSync(join(dir, 'journal.jsonl'), 'utf8');
    h.deps.sourceRecord = (path: string) => ({ path, commit: NEW, blob: OLD });
    const accept = ['accept', '--release', id, '--source', 'docs/x.md'];
    const confirm = h.deps.confirm;
    h.deps.confirm = (o: any) => confirmOwner({ ...o, env: { CLAUDECODE: '1' } });
    await expect(h.run(...accept)).rejects.toThrow(/automated/);
    expect(readdirSync(dir).some((f) => f.startsWith('manual-acceptance'))).toBe(false);
    h.deps.confirm = confirm;
    await expect(h.run('accept', '--release', id)).rejects.toThrow(/--source/);
    const { status, path } = await h.run(...accept);
    expect(status).toBe('MANUALLY_ACCEPTED');
    expect(h.confirm.mock.calls.at(-1)![0].phrases).toEqual(['ACCEPT ' + id]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      status: 'MANUALLY_ACCEPTED',
      runnerObservation: 'NOT RECORDED',
      sources: [{ path: 'docs/x.md', commit: NEW }],
    });
    expect(readFileSync(join(dir, 'journal.jsonl'), 'utf8')).toBe(before);
    expect(releaseCondition(dir)).toBe('MANUALLY_ACCEPTED');
    h.cleanup();
  });

  it('refuses to accept a partial or failed release manually', async () => {
    const h = harness({ changed: ['protectedImages'], paths: ['src/App.tsx'] });
    h.failAt('hosting');
    await h.run('release');
    const { id } = findRelease(h.home)!;
    await expect(h.run('accept', '--release', id, '--source', 'x')).rejects.toThrow(
      /without guard verification: hosting.*PARTIAL_DEPLOYMENT/
    );
    h.cleanup();
  });

  it('does not verify or accept a release that was rolled back', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(429));
    await h.run('release');
    h.failLogs(null);
    await h.run('rollback'); // pins traffic, the deployed revision stays
    const { id, dir } = findRelease(h.home)!;
    expect(releaseCondition(dir)).toBe('ROLLBACK_VERIFIED');
    await expect(h.run('accept', '--release', id, '--source', 'x')).rejects.toThrow(/rolled back/);
    expect((await h.run('complete')).status).toBe('POST_VERIFICATION_FAILED');
    expect(h.result().reason).toContain('traffic is pinned');
    expect(h.runRelease).toHaveBeenCalledTimes(1);
    h.cleanup();
  });

  it('lets a later result override an earlier manual acceptance', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(429));
    await h.run('release');
    const { id, dir } = findRelease(h.home)!;
    h.deps.sourceRecord = (path: string) => ({ path });
    writeFileSync(join(dir, 'manual-acceptance-20260101T000000Z.json'), '{"kind":');
    expect(releaseCondition(dir)).toBe('OBSERVATION_INCOMPLETE'); // damaged: accepts nothing
    await h.run('accept', '--release', id, '--source', 'x');
    expect(releaseCondition(dir)).toBe('MANUALLY_ACCEPTED');
    h.failLogs(null);
    h.setLogs([boom]);
    await h.run('complete');
    expect(releaseCondition(dir)).toBe('OBSERVATION_FAILED');
    h.cleanup();
  });

  it('records a refused snapshot during completion and a problem found before an interrupt', async () => {
    const h = functionsRelease();
    h.failLogs(() => apiError(429));
    await h.run('release');
    const collect = h.deps.collectSnapshot;
    h.deps.collectSnapshot = async () => {
      throw apiError(403);
    };
    await expect(h.run('complete')).rejects.toThrow(/HTTP 403/);
    expect(h.result().status).toBe('POST_VERIFICATION_INCOMPLETE');
    h.deps.collectSnapshot = collect;
    h.prod.functions.protectedImages.allTrafficOnLatestRevision = false;
    let interrupt: (signal: string) => void = () => undefined;
    h.deps.onInterrupt = (finish: any) => {
      interrupt = finish;
      return () => undefined;
    };
    const fetchImpl = h.deps.fetchImpl;
    let status = '';
    h.deps.fetchImpl = async (url: string) => {
      interrupt('SIGINT');
      status ||= h.result().status;
      return fetchImpl(url);
    };
    await h.run('complete');
    expect(status).toBe('POST_VERIFICATION_FAILED');
    h.cleanup();
  });

  it('starts a new journal line after a torn one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ca-ops-01-journal-'));
    appendFileSync(join(dir, 'journal.jsonl'), '{"type":"pl');
    appendJournal(dir, { type: 'result', status: 'X' });
    expect(readJournal(dir).map((e: any) => e.type)).toEqual(['corrupt', 'result']);
    rmSync(dir, { recursive: true, force: true });
  });
});
