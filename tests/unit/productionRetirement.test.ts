// @vitest-environment node
// CA-ARCH-01: the one approved deletion of two Functions from the Production fleet, driven
// through the real command against an emulated Production.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../../scripts/productionIdentity.json';
import { main, parseArgs } from '../../scripts/productionDeploy.mjs';
import { assertAllowedWrite } from '../../scripts/release/productionSnapshot.mjs';
import { confirmOwner, readJournal } from '../../scripts/release/releaseApproval.mjs';
import { planRelease } from '../../scripts/release/releasePlanner.mjs';
import {
  CA_ARCH_01,
  NEW,
  REPOSITORY_RETIREMENT,
  analysisOf,
  candidateOf,
  pinRetirement,
  snapshotOf,
} from './productionDeployFixtures';

const parent = `projects/${manifest.project}/locations/us-central1`;
const ids = Object.keys(manifest.functions) as (keyof typeof manifest.functions)[];
const [LIFECYCLE, READS] = CA_ARCH_01.deletes;
const PHRASE = 'DELETE 2 FUNCTIONS ca-arch-01';
const homes: string[] = [];
beforeEach(() => pinRetirement(CA_ARCH_01));
afterEach(() => {
  pinRetirement(REPOSITORY_RETIREMENT);
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function harness() {
  const home = mkdtempSync(join(tmpdir(), 'ca-arch-01-'));
  homes.push(home);
  const functions = new Map<string, any>(
    [...ids, ...CA_ARCH_01.deletes].map((id) => [
      id,
      {
        name: `${parent}/functions/${id}`,
        state: 'ACTIVE',
        labels: { commit_sha: CA_ARCH_01.sha, commit_dirty: 'false' },
        serviceConfig: { revision: id.toLowerCase() + '-1' },
      },
    ])
  );
  const services = new Set([...functions.keys()].map((id) => id.toLowerCase()));
  const named = (type: string) =>
    ids.filter((id) => manifest.functions[id].type === type).map((id) => ({ name: id }));
  const cloud = { functions, services, jobs: named('scheduler'), triggers: named('eventarc') };
  const deleted: string[] = [];
  const hooks: { onDelete?: (id: string) => void; operation?: (id: string) => any } = {};
  const polls = new Map<string, number>();
  let reads = 0; // the API promises no order
  const reader = {
    principal: 'owner@example.com',
    get: async (service: string, path: string): Promise<any> => {
      if (path.includes('/operations/')) {
        const id = path.split('/').at(-1)!;
        polls.set(id, (polls.get(id) ?? 0) + 1);
        return hooks.operation?.(id) ?? { done: polls.get(id)! > 1 };
      }
      if (service === 'cloudfunctions')
        return structuredClone({
          functions: reads++ % 2 ? [...functions.values()].reverse() : [...functions.values()],
        });
      if (service === 'run')
        return { services: [...services].map((name) => ({ name: `${parent}/services/${name}` })) };
      if (service === 'cloudscheduler') return { jobs: [...cloud.jobs] };
      if (service === 'eventarc') return { triggers: [...cloud.triggers] };
      throw new Error('unmocked ' + service);
    },
  };
  const writer = {
    delete: async (service: string, path: string) => {
      assertAllowedWrite('DELETE', service, path); // the real allowlist
      const id = path.split('/').at(-1)!;
      hooks.onDelete?.(id);
      deleted.push(id);
      functions.delete(id);
      services.delete(id.toLowerCase());
      return { name: `${parent}/operations/${id}` };
    },
  };
  const lines: string[] = [];
  const clock = { t: Date.now() };
  const confirm = vi.fn(async ({ phrases }: { phrases: string[] }) => ({ phrases }));
  const review = { ci: { ok: true, detail: 'ok' }, main: { ok: true, detail: 'on main' } };
  const checkout = { gitHead: NEW, gitStatus: '', origin: 'x' };
  const deps: any = {
    env: {},
    log: (line: string) => lines.push(line),
    error: (line: string) => lines.push(line),
    reader: async () => reader,
    writer: () => writer,
    checkout: () => checkout,
    readFile: (path: string) => readFileSync(path),
    confirm,
    now: () => clock.t,
    sleep: async (ms: number) => void (clock.t += ms),
    candidateReviewOptions: { ci: () => review.ci, onMain: () => review.main },
  };
  const run = (...argv: string[]) => main([...argv, '--release-home', home], deps) as Promise<any>;
  return {
    ...cloud,
    cloud,
    deleted,
    hooks,
    lines,
    deps,
    confirm,
    review,
    checkout,
    home,
    run,
    retire: () => run('retire', '--transition', 'ca-arch-01'),
    journal: () => {
      const base = join(home, 'retirements');
      return existsSync(base)
        ? readdirSync(base).flatMap((name) => readJournal(join(base, name)))
        : [];
    },
  };
}

describe('retirement pin', () => {
  it('pins only Functions that the manifest no longer has', () => {
    if (REPOSITORY_RETIREMENT) expect(REPOSITORY_RETIREMENT).toEqual(CA_ARCH_01);
    for (const id of CA_ARCH_01.deletes) expect(ids).not.toContain(id);
    expect(ids).toHaveLength(67);
  });

  it('allows the DELETE of the pinned Functions and of nothing else', () => {
    const path = (id: string) => `v2/${parent}/functions/${id}`;
    expect(() => assertAllowedWrite('DELETE', 'cloudfunctions', path(READS))).not.toThrow();
    for (const [method, service, target] of [
      ['DELETE', 'cloudfunctions', path('executeCanonicalCommand')],
      ['DELETE', 'cloudfunctions', path(READS) + '/x'],
      ['DELETE', 'cloudfunctions', path(READS).replace(manifest.project, 'ski-school-staging')],
      ['PATCH', 'cloudfunctions', path(READS)],
      ['DELETE', 'run', path(READS)],
    ])
      expect(() => assertAllowedWrite(method, service, target)).toThrow('unapproved Production');
    pinRetirement(null);
    expect(() => assertAllowedWrite('DELETE', 'cloudfunctions', path(READS))).toThrow();
  });

  it('is its own command and never part of a release', () => {
    expect(parseArgs(['retire', '--transition', 'ca-arch-01']).transition).toBe('ca-arch-01');
    for (const command of ['release', 'full', 'hosting', 'rules', 'complete', 'rollback'])
      expect(() => parseArgs([command, '--transition', 'ca-arch-01'])).toThrow('only valid');
  });
});

describe('ordinary release while the deletion is pending', () => {
  const live = () => {
    const snapshot = snapshotOf();
    for (const id of CA_ARCH_01.deletes)
      snapshot.functions[id] = { ...snapshot.functions.optimizeImage, name: id };
    return snapshot;
  };
  const plan = (scope: string, analysis: any = analysisOf()) =>
    planRelease({ snapshot: live(), candidate: candidateOf(), analysis, options: { scope } });

  it('stops every plan with Functions and names the command', () => {
    for (const scope of ['auto', 'full', 'functions']) {
      const p = plan(scope);
      expect(p.status).toBe('BLOCKED');
      expect(p.blocked.map((b: any) => b.code)).toEqual(['DELETE_FUNCTION']);
      expect(p.blocked[0].detail).toContain('retire -- --transition ca-arch-01');
    }
  });

  it('keeps Hosting plannable', () => {
    expect(plan('hosting', analysisOf({ paths: ['src/App.tsx'] }))).toMatchObject({
      status: 'READY',
      phases: ['hosting'],
    });
  });
});

describe('retire command', () => {
  it('shows the deletion without writing anything', async () => {
    const h = harness();
    const result = await h.run('plan', '--transition', 'ca-arch-01');
    expect(result).toMatchObject({ exitCode: 0, status: 'READY', targets: [LIFECYCLE, READS] });
    expect(h.lines.join('\n')).toContain(PHRASE);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
    expect(h.journal()).toEqual([]);
  });

  it('deletes exactly the two after the typed phrase and verifies the rest', async () => {
    const h = harness();
    const result = await h.retire();
    expect(result).toEqual({ exitCode: 0, status: 'RETIRED_AND_VERIFIED' });
    expect(h.confirm.mock.calls.map(([call]) => call.phrases)).toEqual([[PHRASE]]);
    expect(h.deleted).toEqual([LIFECYCLE, READS]);
    expect([...h.functions.keys()].sort()).toEqual([...ids].sort());
    expect(h.journal().map((e: any) => e.type)).toEqual(['retire-start', 'retire-result']);
    expect(await h.retire()).toMatchObject({ exitCode: 0, status: 'NOTHING_TO_DELETE' });
    expect(h.confirm).toHaveBeenCalledOnce();
  });

  it('does not promise that a repeat removes a leftover service', async () => {
    const h = harness();
    for (const id of CA_ARCH_01.deletes) h.functions.delete(id);
    h.services.delete(LIFECYCLE.toLowerCase());
    expect(await h.retire()).toMatchObject({ exitCode: 1, status: 'INCOMPLETE' });
    expect(h.lines.join('\n')).toContain('separate decision');
    expect(h.deleted).toEqual([]);
  });

  it('is refused to an agent and without a terminal', async () => {
    for (const env of [{ CLAUDECODE: '1' }, {}]) {
      const h = harness();
      h.deps.env = env;
      h.deps.confirm = (options: any) =>
        confirmOwner({
          ...options,
          input: { isTTY: false } as any,
          output: { isTTY: false } as any,
        });
      await expect(h.retire()).rejects.toThrow('owner confirmation');
      expect(h.deleted).toEqual([]);
    }
  });

  it('needs the pinned id, a clean commit on main and green CI', async () => {
    const h = harness();
    await expect(h.run('retire')).rejects.toThrow('no pinned deletion');
    await expect(h.run('retire', '--transition', 'ca-perf-02')).rejects.toThrow('no pinned');
    h.checkout.gitStatus = ' M x';
    await expect(h.retire()).rejects.toThrow('dirty checkout');
    h.checkout.gitStatus = '';
    h.review.ci = { ok: false, detail: 'red' };
    await expect(h.retire()).rejects.toThrow('CI red');
    h.review.ci = { ok: true, detail: 'ok' };
    h.review.main = { ok: false, detail: 'not on main' };
    await expect(h.retire()).rejects.toThrow('not on main');
    pinRetirement(null);
    await expect(h.retire()).rejects.toThrow('no pinned deletion');
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
  });

  const drift: [string, (h: ReturnType<typeof harness>) => void, string][] = [
    ['another commit', (h) => (h.functions.get(READS).labels.commit_sha = NEW), 'approved'],
    ['a dirty build', (h) => (h.functions.get(READS).labels.commit_dirty = 'true'), 'approved'],
    ['a deletion in progress', (h) => (h.functions.get(READS).state = 'DELETING'), 'DELETING'],
    ['a missing Function', (h) => h.functions.delete('optimizeImage'), 'missing'],
    ['a broken Function', (h) => (h.functions.get('optimizeImage').state = 'FAILED'), 'FAILED'],
    [
      'an unknown Function',
      (h) => h.functions.set('x', { ...h.functions.get('optimizeImage'), name: 'x' }),
      'unknown Function',
    ],
    ['a missing job', (h) => h.cloud.jobs.pop(), 'Scheduler jobs'],
    ['a missing trigger', (h) => h.cloud.triggers.pop(), 'Eventarc triggers'],
  ];
  it.each(drift)('deletes nothing with %s', async (_name, change, message) => {
    const h = harness();
    change(h);
    expect(await h.retire()).toMatchObject({ exitCode: 3, status: 'BLOCKED' });
    expect(h.lines.join('\n')).toContain(message);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
  });

  it('deletes nothing when Production changed while the owner was answering', async () => {
    const h = harness();
    h.confirm.mockImplementation(async ({ phrases }) => {
      h.functions.get('optimizeImage').serviceConfig.revision = 'optimizeimage-2';
      return { phrases };
    });
    await expect(h.retire()).rejects.toThrow('changed while waiting');
    expect(h.deleted).toEqual([]);
  });

  it('reports an interrupted deletion and finishes it on the next run', async () => {
    const h = harness();
    h.hooks.onDelete = (id) => {
      if (id === READS) throw new Error('HTTP 503');
    };
    expect(await h.retire()).toEqual({ exitCode: 1, status: 'RETIREMENT_INCOMPLETE' });
    expect(h.journal().at(-1)).toMatchObject({ failure: 'HTTP 503' });
    h.hooks.onDelete = undefined;
    expect(await h.retire()).toMatchObject({ status: 'RETIRED_AND_VERIFIED' });
    expect(h.deleted).toEqual([LIFECYCLE, READS]);
  });

  it('does not call a failed or endless operation a success', async () => {
    for (const operation of [() => ({ done: true, error: { message: 'denied' } }), () => ({})]) {
      const h = harness();
      h.hooks.operation = operation;
      expect(await h.retire()).toMatchObject({ exitCode: 1, status: 'RETIREMENT_INCOMPLETE' });
      expect(h.deleted).toEqual([LIFECYCLE]);
    }
  });

  it('reports a leftover service and any side effect on the rest of the fleet', async () => {
    const effects: [(h: ReturnType<typeof harness>) => void, string][] = [
      [(h) => h.services.add(READS.toLowerCase()), 'Cloud Run service still exists'],
      [(h) => h.services.delete('optimizeimage'), 'other Cloud Run services changed'],
      [(h) => (h.functions.get('optimizeImage').serviceConfig.revision = 'z'), 'optimizeImage'],
      [(h) => h.cloud.jobs.pop(), 'Scheduler jobs changed'],
      [(h) => h.cloud.triggers.pop(), 'Eventarc triggers changed'],
    ];
    for (const [effect, message] of effects) {
      const h = harness();
      h.hooks.operation = (id) => {
        if (id === READS) effect(h);
        return { done: true };
      };
      expect(await h.retire()).toMatchObject({ exitCode: 1, status: 'RETIREMENT_INCOMPLETE' });
      expect(h.journal().at(-1).pending.join()).toContain(message);
    }
  });
});
