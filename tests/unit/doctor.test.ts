// @vitest-environment node
// CA-DEV-01: `npm run doctor` on computers described by a context, without running their tools.
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import manifest from '../../scripts/productionIdentity.json';
import {
  exitCodeOf,
  formatReport,
  runDoctor,
  systemContext,
  stagingEnvironmentProblems,
} from '../../scripts/doctor.mjs';
import { webEnvironment } from './productionDeployFixtures';

const root = process.cwd();
const staging = (overrides: Record<string, string> = {}) => ({
  VITE_FIREBASE_API_KEY: 'staging-key-value',
  VITE_FIREBASE_APP_ID: '1:42:web:abc',
  VITE_FIREBASE_AUTH_DOMAIN: 'ski-school-staging.firebaseapp.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '42',
  VITE_FIREBASE_PROJECT_ID: 'ski-school-staging',
  VITE_FIREBASE_STORAGE_BUCKET: 'ski-school-staging.firebasestorage.app',
  ...overrides,
});

const answers: Record<string, string> = {
  'git --version': 'git version 2.50.1.windows.1',
  'git remote': 'https://github.com/Frik580/SkiAcademy_DB.git',
  'git ls-files': 'finish-feature.ps1',
  'java -version': 'openjdk version "21.0.13.1" 2026-11-17 LTS',
  'pwsh --version': 'PowerShell 7.7.1',
  'gh --version': 'gh version 2.108.0',
  'gh auth': 'Logged in to github.com account somebody',
  'node login:list': '{"status":"success","result":[{"user":{"email":"somebody@example.com"}}]}',
};

/** A ready Windows computer; each test breaks one thing. */
function computer({
  tools = {},
  missing = [],
  ...overrides
}: {
  tools?: Record<string, string | null>;
  missing?: string[];
  [key: string]: unknown;
} = {}) {
  const known: Record<string, string | null> = { ...answers, ...tools };
  const lock = {
    packages: {
      '': { version: '1.0.0' },
      'node_modules/vite': { version: '6.4.6' },
      'node_modules/fsevents': { version: '2.3.3', optional: true },
      'node_modules/@esbuild/win32-x64': { version: '0.25.0', optional: true },
    },
  };
  const installed = {
    packages: {
      'node_modules/vite': { version: '6.4.6' },
      'node_modules/@esbuild/win32-x64': { version: '0.25.0', optional: true },
    },
  };
  return {
    root,
    env: {} as Record<string, string>,
    platform: 'win32',
    arch: 'x64',
    nodeVersion: '22.24.0',
    execPath: 'node',
    temporary: 'temporary-directory',
    run: vi.fn((command: string, args: string[], _options?: { cwd?: string }) => {
      const words = args[0] === '-C' ? args.slice(2) : args;
      const word = command === 'node' ? words[1] : words[0];
      const output = known[`${command} ${word}`];
      return { found: output !== null, ok: typeof output === 'string', output: output ?? '' };
    }),
    exists: (path: string) => !missing.some((name) => path.endsWith(name.split('/').join(sep))),
    readJson: (path: string) => {
      if (path.endsWith('.package-lock.json')) return installed;
      if (path.endsWith('package-lock.json')) return lock;
      return manifest;
    },
    loadViteEnv: async () => (mode: string) => (mode === 'staging' ? staging() : webEnvironment()),
    ...overrides,
  };
}

const find = async (context: ReturnType<typeof computer>, name: string) =>
  (await runDoctor(context)).find((check) => check.name === name);

describe('doctor', () => {
  it('is ready when nothing is missing', async () => {
    const checks = await runDoctor(computer());
    expect(checks.filter(({ status }) => status !== 'PASS')).toEqual([]);
    expect(exitCodeOf(checks)).toBe(0);
    expect(formatReport(checks)).toMatch(/\nREADY: \d+ passed, 0 warnings, 0 failed\.$/);
  });

  it.each([
    ['an old Node.js', { nodeVersion: '20.11.0' }, 'Node.js', 'Node.js 22'],
    ['no Git', { tools: { 'git --version': null } }, 'Git', 'Install Git'],
    ['no Java', { tools: { 'java -version': null } }, 'Java', 'Java 21'],
    ['Java 17', { tools: { 'java -version': 'openjdk version "17.0.2"' } }, 'Java', 'Java 21'],
    ['Java 8', { tools: { 'java -version': 'java version "1.8.0_402"' } }, 'Java', 'Java 21'],
    [
      'no Functions packages',
      { missing: ['functions/node_modules/.package-lock.json'] },
      'Functions dependencies',
      'npm ci --prefix functions',
    ],
    [
      'node_modules copied from another system',
      { missing: ['node_modules/@esbuild/win32-x64'] },
      'Dependencies',
      'npm ci --ignore-scripts',
    ],
    [
      'no Functions build',
      { missing: ['functions/lib/index.js'] },
      'Functions build',
      'npm run build:functions',
    ],
    [
      'a Functions build without the bundle',
      { missing: ['functions/lib/bundle/index.js'] },
      'Functions build',
      'npm run build:functions',
    ],
    [
      'no shared-domain build',
      { missing: ['functions/shared-domain/dist/index.js'] },
      'Functions build',
      'npm run build:functions',
    ],
    [
      'no Staging config',
      { missing: ['.env.staging', '.env.staging.local'] },
      'Staging config',
      'section 4',
    ],
    [
      'certificate checks turned off',
      { env: { NODE_TLS_REJECT_UNAUTHORIZED: '0' } },
      'Shell variables',
      'new terminal',
    ],
  ])('fails with %s and says how to fix it', async (_, broken, name, fix) => {
    const checks = await runDoctor(computer(broken));
    const check = checks.find((entry) => entry.name === name)!;
    expect(check).toMatchObject({ status: 'FAIL', fix: expect.stringContaining(fix) });
    expect(exitCodeOf(checks)).toBe(1);
    expect(formatReport(checks)).toContain('\nNOT READY: ');
  });

  it.each([
    ['a newer Node.js', { nodeVersion: '24.1.0' }, 'Node.js'],
    ['another origin', { tools: { 'git remote': '/tmp/copy' } }, 'Git origin'],
    ['no PowerShell', { tools: { 'pwsh --version': null } }, 'PowerShell'],
    ['no GitHub CLI', { tools: { 'gh --version': null } }, 'GitHub CLI'],
    ['no GitHub sign-in', { tools: { 'gh auth': null } }, 'GitHub CLI'],
    ['no finish script', { missing: ['finish-feature.ps1'] }, 'finish'],
    ['a local copy of the finish script', { tools: { 'git ls-files': null } }, 'finish'],
    ['an old exclusion of the finish script', { tools: { 'git check-ignore': '' } }, 'finish'],
    ['no Firebase account', { tools: { 'node login:list': '{"result":[]}' } }, 'Firebase account'],
    ['an unreadable Firebase answer', { tools: { 'node login:list': 'x' } }, 'Firebase account'],
    ['a shell override', { env: { VITE_FIREBASE_API_KEY: 'shell-value' } }, 'Shell variables'],
    ['a shell project', { env: { GCLOUD_PROJECT: 'other-project' } }, 'Shell variables'],
  ])('only warns about %s', async (_, broken, name) => {
    const checks = await runDoctor(computer(broken));
    expect(checks.find((entry) => entry.name === name)).toMatchObject({
      status: 'WARN',
      fix: expect.any(String),
    });
    expect(exitCodeOf(checks)).toBe(0);
  });

  it('only warns about a missing Production config, which Hosting releases need', async () => {
    const loadViteEnv = async () => (mode: string) => (mode === 'staging' ? staging() : {});
    const check = await find(computer({ loadViteEnv }), 'Production config');
    expect(check).toMatchObject({ status: 'WARN', fix: expect.stringContaining('section 5') });
    expect(check!.detail).toContain('VITE_FIREBASE_APP_ID is missing');
  });

  it('notices packages of another version', async () => {
    const context = computer();
    const { readJson } = context;
    context.readJson = (path: string) =>
      path.endsWith('.package-lock.json')
        ? { packages: { 'node_modules/vite': { version: '6.0.0' } } }
        : readJson(path);
    expect(await find(context, 'Dependencies')).toMatchObject({
      status: 'FAIL',
      detail: '1 packages differ from package-lock.json',
    });
  });

  it('works before npm ci, when Vite cannot be loaded', async () => {
    const loadViteEnv = async () => {
      throw new Error('Cannot find module vite');
    };
    const checks = await runDoctor(
      computer({ loadViteEnv, missing: ['node_modules/.package-lock.json'] })
    );
    expect(checks.find(({ name }) => name === 'Dependencies')!.status).toBe('FAIL');
    expect(checks.find(({ name }) => name === 'Web config')!.status).toBe('WARN');
  });

  it('does not read release modules with an old Node.js', async () => {
    const loadViteEnv = vi.fn();
    await runDoctor(computer({ nodeVersion: '18.0.0', loadViteEnv }));
    expect(loadViteEnv).not.toHaveBeenCalled();
  });

  it('shows neither config values nor account names', async () => {
    const context = computer({
      env: { VITE_FIREBASE_API_KEY: 'shell-secret' },
      loadViteEnv: async () => () => staging({ VITE_FIREBASE_APP_ID: 'wrong-app-value' }),
    });
    const report = formatReport(await runDoctor(context));
    expect(report).not.toMatch(/shell-secret|wrong-app-value|staging-key-value|somebody/);
  });

  it('runs only commands that read, and keeps the Firebase CLI out of the project', async () => {
    const context = computer();
    await runDoctor(context);
    const commands = context.run.mock.calls.map(([command, args]) =>
      [command, ...args.filter((arg) => arg !== '-C' && arg !== root)].join(' ')
    );
    expect(commands.map((command) => command.replace(/^node .*firebase\.js/, 'firebase'))).toEqual([
      'git --version',
      'git remote get-url origin',
      'java -version',
      'pwsh --version',
      'gh --version',
      'gh auth status --hostname github.com',
      'git ls-files --error-unmatch finish-feature.ps1',
      'git check-ignore --no-index finish-feature.ps1 scripts/finish-feature.test.ps1',
      'firebase login:list --json',
    ]);
    expect(context.run.mock.lastCall![2]).toEqual({ cwd: 'temporary-directory' });
  });

  it('recognises the finish script with real Git', async () => {
    const repository = mkdtempSync(join(tmpdir(), 'doctor-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args]);
    try {
      const { run } = await systemContext(repository);
      const context = computer({ root: repository });
      context.run.mockImplementation((command: string, args: string[]) =>
        command === 'git' ? run(command, args) : { found: true, ok: true, output: '7.7.1' }
      );
      const finish = async () => (await find(context, 'finish'))!;

      git('init', '-q');
      copyFileSync(join(root, '.nvmrc'), join(repository, '.nvmrc'));
      copyFileSync(join(root, '.nvmrc'), join(repository, 'finish-feature.ps1'));
      expect((await finish()).detail).toContain('is a local copy');
      git('add', 'finish-feature.ps1');
      expect((await finish()).status).toBe('PASS');
      appendFileSync(join(repository, '.git/info/exclude'), '\n/scripts/finish-feature.test.ps1\n');
      expect((await finish()).detail).toContain('exclusions still list');
    } finally {
      rmSync(repository, { recursive: true, force: true });
    }
  });

  it('can start before npm ci: static imports are built-in or its own', () => {
    const source = readFileSync(join(root, 'scripts/doctor.mjs'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(([, from]) => from);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((from) => !from.startsWith('node:'))).toEqual(['./isMainModule.mjs']);
  });
});

describe('Staging config', () => {
  it('accepts the Staging project', () => {
    expect(stagingEnvironmentProblems(staging(), manifest)).toEqual([]);
  });

  it.each(Object.keys(staging()))('names a missing %s', (name) => {
    expect(stagingEnvironmentProblems(staging({ [name]: '' }), manifest)).toEqual([
      name + ' is missing',
    ]);
  });

  it('refuses the Production config', () => {
    const problems = stagingEnvironmentProblems(webEnvironment(), manifest);
    expect(problems).toContain('VITE_FIREBASE_PROJECT_ID points to Production');
    expect(problems).toContain('VITE_FIREBASE_APP_ID points to Production');
  });

  it('refuses another project and an App ID of another sender', () => {
    expect(
      stagingEnvironmentProblems(staging({ VITE_FIREBASE_PROJECT_ID: 'other' }), manifest)
    ).toEqual(['VITE_FIREBASE_PROJECT_ID is not the Staging project']);
    expect(
      stagingEnvironmentProblems(staging({ VITE_FIREBASE_APP_ID: '1:7:web:abc' }), manifest)
    ).toEqual(['VITE_FIREBASE_APP_ID and VITE_FIREBASE_MESSAGING_SENDER_ID do not match']);
  });
});
