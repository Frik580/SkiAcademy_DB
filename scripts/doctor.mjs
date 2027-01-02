// CA-DEV-01: `npm run doctor` checks that this computer is ready for the project.
// It only reads: it installs nothing, writes nothing and never deploys. Messages name variables
// and files, never their values. Only Node built-ins are imported at the top, because the first
// run comes before `npm ci`.
//
// Exit codes: 0 — ready (warnings are allowed), 1 — something required is missing or wrong,
// 2 — the check itself could not run.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainModule } from './isMainModule.mjs';

const REPOSITORY = 'Frik580/SkiAcademy_DB';
const STAGING = 'ski-school-staging';
const JAVA = 21;
const GUIDE = 'docs/operations/development-setup.md';

/** Output is only inspected here: `gh` and `firebase` print account names. */
function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
    ...options,
  });
  return {
    found: result.error?.code !== 'ENOENT',
    ok: result.status === 0,
    // `java -version` answers on stderr.
    output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim(),
  };
}

const pass = (name, detail) => ({ status: 'PASS', name, detail });
const warn = (name, detail, fix) => ({ status: 'WARN', name, detail, fix });
const fail = (name, detail, fix) => ({ status: 'FAIL', name, detail, fix });
const versionIn = (text) => /\d+(?:\.\d+)+/.exec(text)?.[0];

function nodeCheck({ root, nodeVersion }) {
  const wanted = Number(readFileSync(join(root, '.nvmrc'), 'utf8').trim());
  const major = Number(nodeVersion.split('.')[0]);
  const fix = `Install Node.js ${wanted}, or switch to it with nvm or fnm.`;
  if (major < wanted) return fail('Node.js', `${nodeVersion}, needs ${wanted}`, fix);
  if (major > wanted) return warn('Node.js', `${nodeVersion}, CI and Functions use ${wanted}`, fix);
  return pass('Node.js', nodeVersion);
}

function gitChecks({ root, run }) {
  const git = run('git', ['--version']);
  if (!git.ok) return [fail('Git', 'not found', 'Install Git.')];
  const origin = run('git', ['-C', root, 'remote', 'get-url', 'origin']);
  const isProject = new RegExp(`[:/]${REPOSITORY}(\\.git)?$`, 'i').test(origin.output);
  return [
    pass('Git', versionIn(git.output)),
    origin.ok && isProject
      ? pass('Git origin', REPOSITORY)
      : warn(
          'Git origin',
          `is not ${REPOSITORY}`,
          'finish and releases need it. Clone the repository, or correct it with git remote set-url.'
        ),
  ];
}

function javaCheck({ run }) {
  const fix = `Install a Java ${JAVA} JDK. The Firebase emulators need it.`;
  const java = run('java', ['-version']);
  if (!java.ok) return fail('Java', 'not found', fix);
  const version = /version "([^"]+)"/.exec(java.output)?.[1] ?? '';
  const major = Number(version.split(/[.+-]/)[0]);
  return major >= JAVA
    ? pass('Java', version)
    : fail('Java', `${version || 'unknown version'}, needs ${JAVA} or newer`, fix);
}

function finishChecks({ root, exists, run }) {
  const checks = [];
  const pwsh = run('pwsh', ['--version']);
  const major = Number(versionIn(pwsh.output)?.split('.')[0]);
  checks.push(
    pwsh.ok && major >= 7
      ? pass('PowerShell', versionIn(pwsh.output))
      : warn('PowerShell', 'version 7 not found', 'Install PowerShell 7. Only finish needs it.')
  );
  if (!run('gh', ['--version']).ok) {
    checks.push(warn('GitHub CLI', 'not found', 'Install GitHub CLI. Only finish needs it.'));
  } else if (!run('gh', ['auth', 'status', '--hostname', 'github.com']).ok) {
    checks.push(warn('GitHub CLI', 'not signed in, or no network', 'Run gh auth login.'));
  } else checks.push(pass('GitHub CLI', 'signed in'));

  const script = 'finish-feature.ps1';
  const git = (...args) => run('git', ['-C', root, ...args]).ok;
  if (!exists(join(root, script))) {
    checks.push(warn('finish', `${script} is missing`, 'Update the branch from main.'));
  } else if (!git('ls-files', '--error-unmatch', script)) {
    checks.push(
      warn(
        'finish',
        `${script} is a local copy, not the version from Git`,
        `Update the branch from main. See ${GUIDE}, section 6.`
      )
    );
  } else if (git('check-ignore', '--no-index', script, 'scripts/finish-feature.test.ps1')) {
    checks.push(
      warn(
        'finish',
        'Git exclusions still list the finish scripts',
        'Remove the finish-feature lines from .git/info/exclude.'
      )
    );
  } else checks.push(pass('finish', `${script} from Git`));
  return checks;
}

function dependencyCheck({ exists, readJson, platform, arch }, name, directory, install) {
  const fix = `Run ${install}.`;
  const installed = join(directory, 'node_modules', '.package-lock.json');
  if (!exists(installed)) return fail(name, 'not installed', fix);
  const actual = readJson(installed).packages;
  const wanted = readJson(join(directory, 'package-lock.json')).packages;
  const wrong = Object.entries(wanted).filter(
    ([path, entry]) =>
      path.startsWith('node_modules/') &&
      (actual[path] ? actual[path].version !== entry.version : !entry.optional)
  );
  if (wrong.length > 0)
    return fail(name, `${wrong.length} packages differ from package-lock.json`, fix);
  // node_modules copied from another computer keep the native files of that system.
  const native = `node_modules/@esbuild/${platform}-${arch}`;
  if (wanted[native] && !exists(join(directory, native)))
    return fail(name, 'installed for another operating system', fix);
  return pass(name, 'match package-lock.json');
}

function browserCheck({ root, exists }) {
  const fix = 'Run npx playwright install chromium. Only E2E tests need it.';
  try {
    const { chromium } = createRequire(join(root, 'package.json'))('playwright-core');
    if (exists(chromium.executablePath())) return pass('Playwright browser', 'installed');
  } catch {
    // Playwright itself is reported with the dependencies.
  }
  return warn('Playwright browser', 'Chromium is not installed', fix);
}

function buildCheck({ root, exists }) {
  const missing = [
    'packages/shared-domain/dist/index.js',
    'functions/shared-domain/dist/index.js',
    'functions/src/generated/deploymentProvenance.ts',
    'functions/lib/index.js',
    'functions/lib/bundle/index.js',
  ].filter((path) => !exists(join(root, path)));
  return missing.length === 0
    ? pass('Functions build', 'present')
    : fail(
        'Functions build',
        `missing ${missing[0]}`,
        'Run npm run build:functions. Unit tests and the emulators need it.'
      );
}

/** Problems of the Staging web config that `npm run dev` uses. Values are never named. */
export function stagingEnvironmentProblems(vite, production) {
  const problems = [
    'VITE_FIREBASE_API_KEY',
    'VITE_FIREBASE_APP_ID',
    'VITE_FIREBASE_AUTH_DOMAIN',
    'VITE_FIREBASE_MESSAGING_SENDER_ID',
    'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_STORAGE_BUCKET',
  ]
    .filter((name) => !vite[name])
    .map((name) => name + ' is missing');
  const foreign = Object.entries(vite)
    .filter(([, value]) => value.includes(production.project) || value.includes(production.number))
    .map(([name]) => name + ' points to Production');
  if (foreign.length > 0) return [...problems, ...foreign];
  const project = vite.VITE_FIREBASE_PROJECT_ID;
  if (project && project !== STAGING)
    problems.push('VITE_FIREBASE_PROJECT_ID is not the Staging project');
  const sender = vite.VITE_FIREBASE_MESSAGING_SENDER_ID;
  const app = vite.VITE_FIREBASE_APP_ID;
  if (sender && app && !app.startsWith(`1:${sender}:web:`))
    problems.push('VITE_FIREBASE_APP_ID and VITE_FIREBASE_MESSAGING_SENDER_ID do not match');
  return problems;
}

async function configChecks({ root, env, exists, readJson, loadViteEnv }) {
  const release = await import('./release/releaseEnvironment.mjs');
  const production = readJson(join(root, 'scripts/productionIdentity.json'));
  const checks = [];

  const shell = release.shellEnvironmentProblems(env);
  const overrides = Object.keys(env).filter((name) => name.startsWith('VITE_'));
  if (release.tlsVerificationDisabled(env)) {
    checks.push(
      fail(
        'Shell variables',
        'NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks',
        'Unset it and open a new terminal.'
      )
    );
  } else if (shell.length + overrides.length > 0) {
    checks.push(
      warn(
        'Shell variables',
        [...shell, ...overrides.map((name) => name + ' overrides every .env file')].join('; '),
        'Unset them, or open a new terminal.'
      )
    );
  } else checks.push(pass('Shell variables', 'nothing overrides the project'));

  let load;
  try {
    load = await loadViteEnv(root);
  } catch {
    checks.push(warn('Web config', 'not checked, Vite is not installed', 'Run npm ci first.'));
    return checks;
  }

  const stagingFix = `Create .env.staging. See ${GUIDE}, section 4.`;
  if (!exists(join(root, '.env.staging')) && !exists(join(root, '.env.staging.local'))) {
    checks.push(
      fail(
        'Staging config',
        '.env.staging is missing: npm run dev would start with a demo project',
        stagingFix
      )
    );
  } else {
    const problems = stagingEnvironmentProblems(load('staging'), production);
    checks.push(
      problems.length > 0
        ? fail('Staging config', problems.join('; '), stagingFix)
        : pass('Staging config', STAGING)
    );
  }

  const problems = release.hostingEnvironmentProblems(load('production'), env);
  checks.push(
    problems.length > 0
      ? warn(
          'Production config',
          problems.join('; '),
          `Only Hosting releases need it. See ${GUIDE}, section 5.`
        )
      : pass('Production config', `Web App "${release.WEB_APP.name}"`)
  );
  return checks;
}

function firebaseCheck({ root, run, exists, execPath, temporary }) {
  const cli = join(root, 'node_modules/firebase-tools/lib/bin/firebase.js');
  const fix = 'Run npx firebase login. Only Staging deploys and releases need it.';
  if (!exists(cli)) return warn('Firebase account', 'not checked, run npm ci first', fix);
  // The CLI may leave a debug log in its working directory, so it does not run in the project.
  const { ok, output } = run(execPath, [cli, 'login:list', '--json'], { cwd: temporary });
  let accounts = 0;
  try {
    accounts = JSON.parse(output.slice(output.indexOf('{'))).result.length;
  } catch {
    // Reported as "not signed in" below.
  }
  return ok && accounts > 0
    ? pass('Firebase account', 'signed in')
    : warn('Firebase account', 'not signed in', fix);
}

/** Every check gets what it needs from the context, so tests can describe another computer. */
export async function runDoctor(context) {
  const { root } = context;
  const node = nodeCheck(context);
  const checks = [
    node,
    ...gitChecks(context),
    javaCheck(context),
    dependencyCheck(context, 'Dependencies', root, 'npm ci --ignore-scripts'),
    dependencyCheck(
      context,
      'Functions dependencies',
      join(root, 'functions'),
      'npm ci --prefix functions --ignore-scripts'
    ),
    buildCheck(context),
  ];
  // The release modules use syntax that an old Node.js cannot read.
  if (node.status !== 'FAIL') checks.push(...(await configChecks(context)));
  checks.push(browserCheck(context), ...finishChecks(context), firebaseCheck(context));
  return checks;
}

export function formatReport(checks) {
  const lines = checks.flatMap(({ status, name, detail, fix }) => [
    `${status}  ${name}: ${detail}`,
    ...(fix ? [`      ${fix}`] : []),
  ]);
  const count = (status) => checks.filter((check) => check.status === status).length;
  const failed = count('FAIL');
  lines.push(
    '',
    `${failed === 0 ? 'READY' : 'NOT READY'}: ${count('PASS')} passed, ${count('WARN')} warnings, ${failed} failed.`
  );
  return lines.join('\n');
}

export const exitCodeOf = (checks) => (checks.some(({ status }) => status === 'FAIL') ? 1 : 0);

export async function systemContext(root) {
  const { tmpdir } = await import('node:os');
  return {
    root,
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    execPath: process.execPath,
    temporary: tmpdir(),
    run: runCommand,
    exists: existsSync,
    readJson: (path) => JSON.parse(readFileSync(path, 'utf8')),
    loadViteEnv: async (directory) => {
      const entry = createRequire(join(directory, 'package.json')).resolve('vite/package.json');
      const { loadEnv } = await import(pathToFileURL(resolve(entry, '../dist/node/index.js')).href);
      return (mode) => loadEnv(mode, directory, 'VITE_');
    },
  };
}

if (isMainModule(import.meta.url)) {
  try {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const checks = await runDoctor(await systemContext(root));
    console.log(formatReport(checks));
    process.exitCode = exitCodeOf(checks);
  } catch (error) {
    console.error('doctor could not finish: ' + error.message);
    process.exitCode = 2;
  }
}
