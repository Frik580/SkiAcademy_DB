// @vitest-environment node
// CA-OPS-02: one check of the local environment for the release plan and the Deploy Guard.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import manifest from '../../scripts/productionIdentity.json';
import {
  WEB_APP,
  hostingEnvironmentProblems,
  shellEnvironmentProblems,
} from '../../scripts/release/releaseEnvironment.mjs';
import { loadHostingEnvironment, validateCheckout } from '../../scripts/productionRelease.mjs';
import { webEnvironment } from './productionDeployFixtures';

const { project, number } = manifest;

describe('Hosting environment', () => {
  it('accepts the Production config', () => {
    expect(hostingEnvironmentProblems(webEnvironment())).toEqual([]);
    expect(
      hostingEnvironmentProblems(
        webEnvironment({
          VITE_FIREBASE_FUNCTIONS_REGION: manifest.region,
          VITE_FIREBASE_DATABASE_ID: '(default)',
        })
      )
    ).toEqual([]);
  });

  it('names every missing variable', () => {
    expect(hostingEnvironmentProblems({ VITE_PUBLIC_HOME_READ_MODEL: 'true' })).toEqual(
      expect.arrayContaining(Object.keys(webEnvironment()).map((name) => name + ' is missing'))
    );
  });

  it.each(Object.keys(webEnvironment()))('refuses a config without %s', (name) => {
    const vite = webEnvironment();
    delete vite[name];
    expect(hostingEnvironmentProblems(vite)).toEqual([name + ' is missing']);
    expect(hostingEnvironmentProblems({ ...vite, [name]: '' })).toEqual([name + ' is missing']);
  });

  it.each([
    ['project', 'VITE_FIREBASE_PROJECT_ID', 'other-project'],
    ['sender', 'VITE_FIREBASE_MESSAGING_SENDER_ID', '1'],
    ['project of the App ID', 'VITE_FIREBASE_APP_ID', '1:1:web:abc'],
    ['Web App of the same project', 'VITE_FIREBASE_APP_ID', `1:${number}:web:abc`],
    ['bucket', 'VITE_FIREBASE_STORAGE_BUCKET', project + '.appspot.com'],
    ['region', 'VITE_FIREBASE_FUNCTIONS_REGION', 'europe-west1'],
    ['database', 'VITE_FIREBASE_DATABASE_ID', 'other'],
    ['emulators', 'VITE_USE_FIREBASE_EMULATORS', 'true'],
    ['Staging', 'VITE_FIREBASE_AUTH_DOMAIN', 'ski-school-staging.firebaseapp.com'],
  ])('refuses a wrong %s without showing it', (_, name, value) => {
    const problems = hostingEnvironmentProblems(webEnvironment({ [name]: value }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp('^' + name + ' '));
    expect(problems[0]).not.toContain(value);
  });

  it('tells a shell variable from a file', () => {
    const wrong = { VITE_FIREBASE_APP_ID: 'x' };
    expect(hostingEnvironmentProblems(webEnvironment(wrong), wrong)[0]).toContain('in the shell');
    expect(hostingEnvironmentProblems(webEnvironment(wrong))[0]).not.toContain('in the shell');
  });
});

describe('shell environment', () => {
  it('accepts an empty and an explicit Production environment', () => {
    expect(shellEnvironmentProblems({})).toEqual([]);
    expect(shellEnvironmentProblems({ GCLOUD_PROJECT: project })).toEqual([]);
  });
  it.each([
    ['GCLOUD_PROJECT', 'other'],
    ['GOOGLE_CLOUD_PROJECT', 'other'],
    ['FIREBASE_PROJECT', 'other'],
    ['VITE_FIREBASE_PROJECT_ID', 'other'],
    ['FIREBASE_CONFIG', '{}'],
    ['FIREBASE_CLI_EXPERIMENTS', 'x'],
    ['FIREBASE_EMULATOR_HUB', 'localhost'],
    ['CARVE_STAGING_FUNCTIONS_GUARD', '1'],
    ['VITE_USE_FIREBASE_EMULATORS', 'true'],
    ['NODE_TLS_REJECT_UNAUTHORIZED', '0'],
  ])('refuses %s', (name, value) => {
    expect(shellEnvironmentProblems({ [name]: value })).toEqual([expect.stringContaining(name)]);
  });
});

describe('env files as Vite reads them', () => {
  let dir: string;
  const write = (file: string, vars: Record<string, string>) =>
    writeFileSync(
      join(dir, file),
      Object.entries(vars)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')
    );
  const problems = () => hostingEnvironmentProblems(loadHostingEnvironment(dir), process.env);
  const staging = Object.fromEntries(
    Object.keys(webEnvironment()).map((name) => [name, 'ski-school-staging'])
  );

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ca-ops-02-'));
    // CI and the local shell may define VITE_* variables, and those win over files.
    for (const name of Object.keys(process.env))
      if (name.startsWith('VITE_')) vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds the config in .env.production.local and leaves files and process.env alone', () => {
    write('.env.production', { VITE_PUBLIC_HOME_READ_MODEL: 'true' });
    write('.env.production.local', webEnvironment());
    const before = { ...process.env };
    expect(problems()).toEqual([]);
    expect({ ...process.env }).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(['.env.production', '.env.production.local']);
  });
  it('reports the state of a new computer: only the committed switches', () => {
    write('.env.production', { VITE_PUBLIC_HOME_READ_MODEL: 'true' });
    expect(problems()).toHaveLength(6);
  });
  it('ignores the files of Staging, which another mode reads', () => {
    write('.env.staging', staging);
    write('.env.staging.local', staging);
    expect(problems()[0]).toBe('VITE_FIREBASE_PROJECT_ID is missing');
    write('.env.production.local', webEnvironment());
    expect(problems()).toEqual([]);
  });
  it('lets .env.production.local override .env, and not the other way round', () => {
    write('.env', staging);
    write('.env.production.local', webEnvironment());
    expect(problems()).toEqual([]);
    write('.env', webEnvironment());
    write('.env.production.local', staging);
    expect(problems()).toHaveLength(6);
    expect(problems().every((p) => p.endsWith('points to Staging'))).toBe(true);
  });
  it('lets the shell override a correct file, as the build would', () => {
    write('.env.production.local', webEnvironment());
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'ski-school-staging');
    expect(problems()).toEqual([
      'VITE_FIREBASE_PROJECT_ID points to Staging (set in the shell, not in a file)',
    ]);
  });
});

describe('Deploy Guard', () => {
  const sha = 'b'.repeat(40);
  const guard = (phases: unknown, vite: Record<string, string>, env = {}, scope = 'release') =>
    validateCheckout(
      { project, environment: 'production', scope, mode: 'normal', sha, phases },
      scope,
      env,
      {
        gitHead: sha,
        gitStatus: '',
        origin: 'https://github.com/Frik580/SkiAcademy_DB.git',
        vite,
        rc: JSON.parse(readFileSync('.firebaserc', 'utf8')),
        config: JSON.parse(readFileSync('firebase.json', 'utf8')),
      }
    );

  it.each([[['functions']], [['firestore', 'storage']], [['indexes']]])(
    'does not ask %j for the Hosting config',
    (phases) => expect(() => guard(phases, {})).not.toThrow()
  );
  it.each([[['hosting']], [['functions', 'hosting']], [undefined]])(
    'still refuses %j without it',
    (phases) => expect(() => guard(phases, {})).toThrow(/Hosting environment: .*APP_ID is missing/)
  );
  it('still refuses the external Hosting and full releases without it', () => {
    for (const scope of ['hosting', 'full'])
      expect(() => guard(['functions'], {}, {}, scope)).toThrow('Hosting environment');
  });
  it('accepts Hosting with the Production config and only with the expected Web App', () => {
    expect(() => guard(['hosting'], webEnvironment())).not.toThrow();
    const other = webEnvironment({ VITE_FIREBASE_APP_ID: `1:${number}:web:abc` });
    expect(() => guard(['hosting'], other)).toThrow(WEB_APP.name);
  });
  it('refuses an unsafe shell for every phase', () => {
    for (const phase of ['functions', 'hosting', 'firestore', 'indexes'])
      expect(() => guard([phase], webEnvironment(), { FIREBASE_CONFIG: '{}' })).toThrow('unsafe');
  });
});
