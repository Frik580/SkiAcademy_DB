// CA-OPS-01: automated evidence. Every record is produced from real reads of the candidate
// checkout, GitHub CI and Production at plan time. A check that cannot be proven fails the
// release instead of producing PASS.
import { spawnSync } from 'node:child_process';
import { automatedIamEvidence } from '../productionInitialIam.mjs';
import { PHASE_ORDER, PROJECT } from './releasePlanner.mjs';

const REPOSITORY = 'Frik580/SkiAcademy_DB';

export function githubChecks(sha, run = spawnSync) {
  const result = run('gh', ['api', `repos/${REPOSITORY}/commits/${sha}/check-runs?per_page=100`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0)
    return { ok: false, detail: 'gh api failed: ' + (result.stderr || '').trim().slice(0, 200) };
  const runs = JSON.parse(result.stdout).check_runs ?? [];
  const bad = runs.filter(
    (r) => r.status !== 'completed' || !['success', 'skipped', 'neutral'].includes(r.conclusion)
  );
  return {
    ok: runs.length > 0 && bad.length === 0,
    detail: runs.length
      ? runs.length +
        ' check run(s), ' +
        bad.length +
        ' not successful' +
        (bad[0] ? ': ' + bad[0].name : '')
      : 'no CI check runs for this commit',
    runs: runs.map((r) => ({ name: r.name, conclusion: r.conclusion })),
  };
}

export function gitOnMain(sha, run = spawnSync, platform = process.platform) {
  const git = (args) => run('git', args, { encoding: 'utf8', windowsHide: true });
  // Schannel exists only in Git for Windows; elsewhere Git rejects it before connecting.
  const tls = platform === 'win32' ? ['-c', 'http.sslBackend=schannel'] : [];
  const fetch = git([...tls, 'fetch', '--quiet', 'origin', 'main']);
  if (fetch.status !== 0) return { ok: false, detail: 'git fetch origin main failed' };
  const ancestor = git(['merge-base', '--is-ancestor', sha, 'origin/main']);
  return {
    ok: ancestor.status === 0,
    detail: ancestor.status === 0 ? 'on origin/main' : 'not on origin/main',
  };
}

export async function candidateReview({ sha, checkout, ci = githubChecks, onMain = gitOnMain }) {
  const checks = [];
  const fail = (detail) => {
    throw new Error('candidateReview: ' + detail);
  };
  if (checkout.gitHead !== sha) fail('HEAD is not the candidate');
  if (checkout.gitStatus !== '') fail('dirty checkout');
  checks.push('clean checkout at candidate');
  const main = onMain(sha);
  if (!main.ok) fail(main.detail);
  checks.push(main.detail);
  const status = ci(sha);
  if (!status.ok) fail('CI ' + status.detail);
  checks.push('CI ' + status.detail);
  return { checks, ci: status.runs ?? [] };
}

export async function rollbackReadiness({ reader, plan, snapshot }) {
  const { get } = reader;
  const fn = plan.components.functions;
  const targets = { hosting: {}, rules: {}, functions: {} };
  const checks = [];
  if (plan.phases.includes('hosting')) {
    Object.assign(targets.hosting, snapshot.hosting.versions);
    checks.push('Hosting versions FINALIZED: ' + Object.keys(targets.hosting).join(', '));
  }
  for (const key of ['firestore', 'storage'])
    if (plan.phases.includes(key)) {
      const ruleset = snapshot.rules[key].ruleset;
      const set = await get('firebaserules', 'v1/' + ruleset);
      if (set.name !== ruleset) throw new Error('rollback: ruleset unavailable ' + ruleset);
      targets.rules[key] = ruleset;
      checks.push(key + ' ruleset retained');
    }
  for (const id of fn?.targets ?? []) {
    if (fn.operations[id] !== 'PATCH') continue;
    const live = snapshot.functions[id];
    const name = live.service + '/revisions/' + live.revision;
    const revision = await get('run', 'v2/' + name);
    const ready = revision.conditions?.some(
      (c) => c.type === 'Ready' && c.state === 'CONDITION_SUCCEEDED'
    );
    if (revision.name !== name || !ready) throw new Error('rollback: revision not Ready ' + name);
    targets.functions[id] = { service: live.service, revision: live.revision };
  }
  if (Object.keys(targets.functions).length)
    checks.push(
      Object.keys(targets.functions).length + ' baseline revision(s) Ready for traffic rollback'
    );
  const creates = (fn?.targets ?? []).filter((id) => fn.operations[id] === 'CREATE');
  return {
    targets,
    checks,
    limitations: [
      'Firebase has no atomic multi-resource rollback: Hosting, Functions and Rules are reverted one by one.',
      'Rollback restores code and configuration, never data.',
      ...(plan.components.indexes?.create.length
        ? ['Created indexes stay; they are additive.']
        : []),
      ...(creates.length
        ? ['New Functions have no automatic rollback: ' + creates.join(', ')]
        : []),
    ],
  };
}

export function transitionOrder(plan) {
  const why = {
    indexes: 'additive; READY before dependent code',
    functions: 'server before client; Firebase plan preview before other writes',
    firestore: 'after Functions, before the client that relies on it',
    storage: 'after Functions, before the client that relies on it',
    hosting:
      plan.components.hosting.action === 'SYNC'
        ? 'clone primary to carveacademy'
        : 'last: new client only after verified server',
  };
  return {
    order: plan.phases,
    rationale: Object.fromEntries(plan.phases.map((p) => [p, why[p]])),
    canonical: PHASE_ORDER,
  };
}

export function compatibility(plan) {
  if (plan.blocked.length) throw new Error('compatibility: blocked plan');
  return {
    risk: plan.risk,
    reasons: plan.riskReasons,
    confirmations: plan.confirmations,
    checks: [
      'no Function deletion or rename',
      'no IAM or identity manifest change',
      'no Scheduler/Eventarc definition change',
      'no TEST-only index in the delta',
      'every skipped Function proven equivalent at its own commit',
    ],
  };
}

export function isolation(plan, snapshot, fingerprints) {
  const fn = plan.components.functions;
  const functions = {};
  for (const id of Object.keys(fn.operations)) {
    const live = snapshot.functions[id];
    if (fn.operations[id] !== 'SKIP' || !live || live.sha === plan.candidateSha) continue;
    const before = fingerprints(live.sha)?.functions[id]?.hash;
    const after = fingerprints(plan.candidateSha)?.functions[id]?.hash;
    // A Function deferred by explicit selection keeps its own commit; the planner has already
    // proven that it shares no changed module with any selected target.
    const deferred = (plan.deferred ?? []).includes(id);
    if (!before || !after || (before !== after && !deferred))
      throw new Error('isolation not proven for ' + id);
    functions[id] = {
      liveSha: live.sha,
      fingerprint: before,
      candidateFingerprint: after,
      ...(deferred ? { deferred: true } : {}),
    };
  }
  return {
    method: 'git-tree source fingerprint (scripts/release/functionsFingerprint.mjs)',
    functions,
  };
}

export async function iamEvidence(reader) {
  return automatedIamEvidence(reader);
}

export const EVIDENCE_PROJECT = PROJECT;
