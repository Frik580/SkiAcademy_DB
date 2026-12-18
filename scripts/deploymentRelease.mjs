import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_TARGET_SPECS, parseHostingBuildInfo, runGit } from './deploymentProvenance.mjs';
import {
  parseFunctionTargetsFromDeployCommand,
  parseVerifyArgv,
  printVerificationLines,
  runVerificationWithPostDeployRetry,
} from './deploymentVerification.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const verifyScriptPath = join(scriptsDir, 'verifyDeployment.mjs');

export function releaseKeyToVerificationArgv(releaseKey, spec, functionTargets) {
  const environment = spec.environment;
  if (spec.scope === 'full') return ['--environment', environment, '--functions'];
  if (spec.scope === 'hosting') {
    return ['--environment', environment];
  }
  const argv = ['--environment', environment, '--functions-only'];
  // CA-OPS-01: after a selective release only the deployed targets carry the release commit.
  const targets = functionTargets ?? parseFunctionTargetsFromDeployCommand(spec.deploy);
  if (targets && targets.length > 0) {
    argv.push('--function', targets.join(','));
  }
  return argv;
}

export function buildVerifyNodeCommand(verifyArgv) {
  return {
    execPath: process.execPath,
    args: ['--use-system-ca', verifyScriptPath, ...verifyArgv],
  };
}

export async function runRelease(key, options = {}) {
  if (!Object.hasOwn(RELEASE_TARGET_SPECS, key))
    return { exitCode: 2, error: 'invalid-release-key' };
  const spec = RELEASE_TARGET_SPECS[key];
  if (spec.environment === 'staging') {
    const rc = JSON.parse(readFileSync('.firebaserc', 'utf8'));
    const stage = 'ski-school-staging';
    const environment = options.env ?? process.env;
    if (
      rc.projects.staging !== stage ||
      rc.projects.prod !== 'ski-school-8f3ca' ||
      rc.targets[stage]?.hosting?.primary?.join() !== stage ||
      ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'VITE_FIREBASE_PROJECT_ID'].some(
        (k) => environment[k] && environment[k] !== stage
      )
    ) {
      return { exitCode: 2, error: 'invalid-staging-target' };
    }
    return runVerifiedPhase(key, options);
  }
  const {
    spawnDeploy = defaultSpawnDeploy,
    env = process.env,
    production = {},
    onEvent = () => {},
  } = options;
  const {
    readApproval,
    validateCheckout,
    validatePlan,
    productionReader,
    liveGate,
    checkArtifact,
  } = await import('./productionRelease.mjs');
  const report = {
    project: 'ski-school-8f3ca',
    completed: [],
    failedPhase: 'preflight',
    status: 'PRECONDITION_FAILED',
    changed: null,
  };
  let deployed = false;
  let exitCode = 1;
  let approval, reader;
  const gate = production.liveGate ?? liveGate;
  try {
    approval = (production.readApproval ?? readApproval)(env);
    report.sha = approval.sha;
    validateCheckout(approval, spec.scope, env, production.local);
    const recheck = () => {
      const current = (production.readApproval ?? readApproval)(env);
      if (!isDeepStrictEqual(current, approval)) throw new Error('Approval changed during release');
      validateCheckout(approval, spec.scope, env, production.local);
    };
    report.status = 'PLAN_REJECTED';
    validatePlan(approval);
    report.status = 'PRECONDITION_FAILED';
    reader = await (production.reader ?? productionReader)({
      isFresh: () => Date.parse(approval.expiresAt) > Date.now(),
    });
    await gate(approval, reader, null, report);
    report.completed.push('preflight');
    onEvent({ type: 'phase-done', phase: 'preflight' });
    const syncOnly = approval.hostingMode === 'sync';
    for (const phase of approval.phases.filter(
      (p) => (p === 'hosting' && !syncOnly) || p === 'functions'
    )) {
      report.failedPhase = 'build:' + phase;
      report.status = 'BUILD_FAILED';
      const build = spawnDeploy(
        phase === 'hosting' ? 'npm run build:prod' : 'npm run build:functions',
        env
      );
      if (build.status !== 0) throw new Error(report.failedPhase);
      (production.checkArtifact ?? checkArtifact)(phase, approval.sha);
      report.completed.push(report.failedPhase);
      onEvent({ type: 'phase-done', phase: report.failedPhase });
    }
    report.status = 'PRECONDITION_FAILED';
    report.failedPhase = 'baseline';
    await gate(approval, reader, null, report);
    for (const phase of approval.phases) {
      report.failedPhase = phase;
      report.status = deployed ? 'PARTIAL_DEPLOYMENT' : 'PRECONDITION_FAILED';
      recheck();
      validatePlan(approval);
      if ((phase === 'hosting' && !syncOnly) || phase === 'functions')
        (production.checkArtifact ?? checkArtifact)(phase, approval.sha);
      report.status = deployed ? 'PARTIAL_DEPLOYMENT' : 'DEPLOYMENT_FAILED';
      onEvent({ type: 'phase-start', phase });
      const verifyPhase = async (name) => {
        deployed = true;
        report.completed.push(name);
        onEvent({ type: 'phase-done', phase: name });
        report.failedPhase = 'verify:' + name;
        report.status = 'VERIFICATION_FAILED';
        await gate(approval, reader, name, report);
      };
      if (phase === 'indexes') {
        // Additive index creation, then READY. Deletion only when separately confirmed.
        if (!production.applyIndexes) throw new Error('index phase requires the CA-OPS-01 runner');
        await production.applyIndexes(approval, reader, report);
        await verifyPhase('indexes');
        report.completed.push('verify:indexes');
      } else if (phase === 'hosting' || phase === 'functions') {
        const result = await runVerifiedPhase(phase + ':prod', {
          ...options,
          spawnDeploy: (command, environment) => spawnDeploy(command, environment),
          env: phase === 'functions' ? { ...env, CARVE_FUNCTION_PHASE: approval.sha } : env,
          verifyPhase,
          full: spec.scope === 'full',
          functionTargets: spec.scope === 'release' ? approval.functionTargets : undefined,
          cloneOnly: phase === 'hosting' && syncOnly,
          // In SYNC mode the expected artifact is the live primary build, not a local build.
          syncVerify: production.syncVerify && ((o) => production.syncVerify(approval, o)),
          beforeClone: async () => {
            report.completed.push('verify:hosting');
            report.failedPhase = 'clone';
            report.status = 'HOSTING_SYNC_FAILED';
            recheck();
            validatePlan(approval);
            await gate(approval, reader, 'beforeClone', report);
          },
        });
        if (result.exitCode !== 0) {
          exitCode = result.exitCode;
          throw new Error(report.failedPhase);
        }
        report.completed.push(phase === 'hosting' ? 'verify:clone' : 'verify:functions');
        onEvent({ type: 'phase-verified', phase, report: structuredClone(report) });
      } else {
        const command =
          phase === 'firestore'
            ? RELEASE_TARGET_SPECS['rules:prod'].deploy
            : 'firebase deploy --project prod --only storage';
        const result = spawnDeploy(command, env);
        if (result.status !== 0) throw new Error(phase);
        await verifyPhase(phase);
        report.completed.push('verify:' + phase);
        onEvent({ type: 'phase-verified', phase, report: structuredClone(report) });
      }
    }
    return {
      exitCode: 0,
      deployed: true,
      verified: true,
      report: { ...report, failedPhase: null, status: 'DEPLOYED_AND_VERIFIED' },
    };
  } catch (error) {
    report.reason = error.message;
    report.sha ??= runGit(process.cwd(), ['rev-parse', 'HEAD']);
    if (
      reader &&
      ['DEPLOYMENT_FAILED', 'PARTIAL_DEPLOYMENT', 'HOSTING_SYNC_FAILED'].includes(report.status) &&
      ['indexes', 'functions', 'hosting', 'clone', 'firestore', 'storage'].includes(
        report.failedPhase
      )
    ) {
      try {
        await gate(approval, reader, report.failedPhase, report);
      } catch (drift) {
        report.drift = drift.message;
      }
      if (
        report.changed?.length ||
        !isDeepStrictEqual(report.hosting, approval.baseline.hosting) ||
        !isDeepStrictEqual(report.rules, approval.baseline.rules)
      )
        deployed = true;
    }
    if (deployed && report.status === 'DEPLOYMENT_FAILED') report.status = 'PARTIAL_DEPLOYMENT';
    report.unchanged = report.changed
      ? Object.keys(approval.operations).filter((id) => !report.changed.includes(id))
      : null;
    report.next = 'Stop. Reconcile live state and rollback runbook before fresh approval.';
    return { exitCode, deployed, verified: false, report };
  }
}

// Shared phase executor. Production orchestration supplies the live verification checkpoints.
export async function runVerifiedPhase(
  releaseKey,
  {
    spawnDeploy = defaultSpawnDeploy,
    runPostVerify = defaultRunPostVerify,
    env = process.env,
    verifyPhase,
    beforeClone,
    full = false,
    functionTargets,
    cloneOnly = false,
    syncVerify,
  } = {}
) {
  const spec = RELEASE_TARGET_SPECS[releaseKey];
  if (!spec?.deploy) {
    return { exitCode: 2, error: 'invalid-release-key' };
  }

  if (spec.environment === 'production' && spawnDeploy === defaultSpawnDeploy)
    throw new Error('Production preflight required');
  // CA-OPS-01 SYNC: the primary site already serves the release; only the clone is missing.
  if (!cloneOnly || spec.scope !== 'hosting' || spec.environment !== 'production') {
    if (cloneOnly) return { exitCode: 2, error: 'clone-only requires production Hosting' };
    const deployResult = spawnDeploy(spec.deploy, env);
    if (deployResult.status !== 0) {
      return { exitCode: deployResult.status === null ? 1 : deployResult.status, deployed: false };
    }
    await verifyPhase?.(spec.scope);
  }
  const verifyArgv = releaseKeyToVerificationArgv(
    releaseKey,
    full && spec.scope === 'hosting' ? RELEASE_TARGET_SPECS['full:prod'] : spec,
    functionTargets
  );
  if (cloneOnly && !syncVerify) return { exitCode: 2, error: 'clone-only requires syncVerify' };
  const syncHosting = spec.environment === 'production' && spec.scope !== 'functions';
  if (syncHosting) {
    // Verify only the source before cloning: the destination still has the previous release.
    const primary = cloneOnly
      ? await syncVerify({ primaryOnly: true })
      : await runPostVerify({ verifyArgv: [...verifyArgv, '--primary-only'], spec, env });
    if (primary.exitCode !== 0) {
      console.error(
        'Partial production release: primary deployment completed, verification failed; carveacademy was not updated.'
      );
      return { exitCode: primary.exitCode, deployed: true, verified: false };
    }
    await beforeClone?.();
    const clone = spawnDeploy(
      'firebase hosting:clone ski-school-8f3ca:live carveacademy:live --project ski-school-8f3ca',
      env
    );
    if (clone.status !== 0) {
      console.error(
        'Partial production release: primary verified, Hosting clone failed; carveacademy was not updated.'
      );
      return { exitCode: clone.status ?? 1, deployed: true, verified: false };
    }
    await verifyPhase?.('clone');
  }
  const verifyResult = cloneOnly
    ? await syncVerify({ primaryOnly: false })
    : await runPostVerify({ verifyArgv, spec, env });
  if (verifyResult.exitCode !== 0) {
    console.error(
      syncHosting
        ? 'Partial production release: clone completed, but Hosting synchronization verification failed.'
        : 'Deployment completed, but provenance verification failed.'
    );
  }
  return {
    exitCode: verifyResult.exitCode,
    deployed: true,
    verified: verifyResult.exitCode === 0,
  };
}

function defaultSpawnDeploy(command, env) {
  return spawnSync(command, {
    stdio: 'inherit',
    shell: true,
    env: { ...env, CARVE_RELEASE: '1' },
  });
}

async function defaultRunPostVerify({ verifyArgv, spec, env }) {
  const parsed = parseVerifyArgv(['node', verifyScriptPath, ...verifyArgv]);
  if (parsed.error) {
    console.error(parsed.error);
    return { exitCode: 2 };
  }

  let expectedHostingBuildInfo;
  if (spec.environment === 'production' && spec.scope !== 'functions') {
    try {
      expectedHostingBuildInfo = parseHostingBuildInfo(
        JSON.parse(readFileSync('dist/build-info.json', 'utf8'))
      );
    } catch (error) {
      console.error(`Cannot verify local Hosting artifact: ${error.message}`);
      return { exitCode: 2 };
    }
  }
  return await runPostDeployVerificationInProcess({
    parsed,
    env,
    expectedHostingBuildInfo,
  });
}

export async function runPostDeployVerificationInProcess({ parsed, env, ...retryOptions }) {
  const result = await runVerificationWithPostDeployRetry({
    cwd: process.cwd(),
    argvMode: parsed.mode,
    environment: parsed.environment,
    target: parsed.target,
    onlyFunctionNames: parsed.onlyFunctionNames,
    env,
    ...retryOptions,
  });
  printVerificationLines(result.lines ?? []);
  if (result.error) {
    console.error(result.error);
  }
  return { exitCode: result.exitCode ?? 1 };
}
