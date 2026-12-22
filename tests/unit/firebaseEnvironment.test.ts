import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { E2E_PROJECT_ID } from '../../e2e/emulator-config';
import {
  assertFirebaseEnvironment,
  FirebaseEnvironmentGuardError,
  PRODUCTION_FIREBASE_PROJECT_ID,
  STAGING_FIREBASE_PROJECT_ID,
} from '../../src/infrastructure/firebase/firebaseEnvironmentGuard';

const repoRoot = process.cwd();

/** Execute the real runner with process and filesystem effects intercepted. */
async function captureE2ERunner(
  argv: string[] = [],
  env: Record<string, string> = {},
  childExitCode = 0,
  diagnosticFailure = false,
  childOutput: { stdout?: string[]; stderr?: string[] } = {},
  platform = process.platform
) {
  const runnerPath = resolve(repoRoot, 'scripts/runE2E.mjs');
  const spawn = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      pid: 12345,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      for (const stream of ['stdout', 'stderr'] as const) {
        for (const chunk of childOutput[stream] ?? []) child[stream].write(chunk);
        child[stream].end();
      }
      child.emit('exit', childExitCode);
      child.emit('close', childExitCode);
    });
    return child;
  });
  const files = new Map([
    [
      resolve(repoRoot, 'functions/.secret.local'),
      'GUEST_ACTION_TOKEN_SECRET=e2e-guest-action-token-secret\n',
    ],
  ]);
  const writeFileSync = vi.fn((path: string, value: string) => files.set(path, value));
  const unlinkSync = vi.fn((path: string) => files.delete(path));
  const fetch = vi.fn(async (_input: URL, _options: unknown) => ({
    ok: true,
    json: async () => ({ documents: [] }),
  }));
  const query = {
    select: vi.fn(() => query),
    limit: vi.fn(() => query),
    get: vi.fn(async () => {
      if (diagnosticFailure) throw new Error('sensitive SDK error');
      return { size: 101 };
    }),
  };
  const db = {
    settings: vi.fn(),
    collection: vi.fn(() => query),
    terminate: vi.fn(async () => {}),
  };
  const app = {};
  const initializeApp = vi.fn(() => app);
  const deleteApp = vi.fn(async () => {});
  const getFirestore = vi.fn(() => db);
  const diagnosticConsole = { ...console, error: vi.fn() };
  const diagnosticTimer = vi.fn(() => 1);
  const clearDiagnosticTimer = vi.fn();
  const diagnosticInterval = vi.fn(() => ({ unref: vi.fn() }));
  const clearDiagnosticInterval = vi.fn();
  const runnerProcess = {
    argv: [process.execPath, runnerPath, ...argv],
    execPath: process.execPath,
    platform,
    pid: process.pid,
    memoryUsage: process.memoryUsage,
    kill: vi.fn(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    env,
    on: vi.fn(),
    off: vi.fn(),
    exitCode: undefined,
  };
  const filesystem = {
    existsSync: (path: string) => files.has(path),
    readFileSync: (path: string) => files.get(path),
    appendFileSync: (path: string, value: string) =>
      files.set(path, (files.get(path) ?? '') + value),
    statSync: (path: string) => ({ size: Buffer.byteLength(files.get(path) ?? '') }),
    mkdirSync: vi.fn(),
    writeFileSync,
    unlinkSync,
  };
  const requireWithEffects = (url: string | URL) => {
    const realRequire = createRequire(url);
    return (id: string) => {
      if (id === 'node:fs') return filesystem;
      if (id === 'node:child_process')
        return {
          spawn,
          spawnSync: vi.fn(() => ({ status: 0, stdout: '12345 1 fixture-start\n' })),
        };
      if (id === 'node:module') return { createRequire: requireWithEffects };
      if (id === 'firebase-admin/app') return { initializeApp, deleteApp };
      if (id === 'firebase-admin/firestore') return { getFirestore };
      if (id.startsWith('.') && id.endsWith('.mjs')) return loadModule(realRequire.resolve(id));
      return realRequire(id);
    };
  };
  const globals = {
    Buffer,
    URL,
    console: diagnosticConsole,
    setTimeout: diagnosticTimer,
    clearTimeout: clearDiagnosticTimer,
    setInterval: diagnosticInterval,
    clearInterval: clearDiagnosticInterval,
    fetch,
    AbortSignal: { timeout: vi.fn() },
    process: runnerProcess,
  };
  const modules = new Map<string, Record<string, unknown>>();
  function loadModule(path: string, entry = false): unknown {
    if (modules.has(path)) return modules.get(path);
    const exports = {};
    modules.set(path, exports);
    // Preserve the real import graph, including diagnostics and process cleanup.
    // Only OS/SDK effects are intercepted; new imports cannot silently disappear.
    const { outputText } = transpileModule(
      readFileSync(path, 'utf8').replace(/import\.meta\.url/g, 'moduleUrl'),
      { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }
    );
    const result = runInNewContext(entry ? `(async () => {\n${outputText}\n})()` : outputText, {
      ...globals,
      moduleUrl: pathToFileURL(path).href,
      require: requireWithEffects(pathToFileURL(path)),
      exports,
    });
    return entry ? result : exports;
  }
  await loadModule(runnerPath, true);
  expect(files.get(resolve(repoRoot, 'functions/.secret.local'))).toBe(
    'GUEST_ACTION_TOKEN_SECRET=e2e-guest-action-token-secret\n'
  );
  expect(files.has(resolve(repoRoot, 'functions/.env.local'))).toBe(false);
  return {
    spawn,
    kill: runnerProcess.kill,
    fetch,
    files,
    exitCode: runnerProcess.exitCode,
    db,
    query,
    initializeApp,
    deleteApp,
    diagnosticConsole,
    diagnosticTimer,
    clearDiagnosticTimer,
    diagnosticInterval,
    clearDiagnosticInterval,
  };
}

function parseEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator <= 0) continue;
    values[trimmed.slice(0, separator)] = trimmed.slice(separator + 1);
  }
  return values;
}

/** Same file order Vite uses: later mode files override `.env`. */
function mergeViteEnv(
  mode: string,
  files: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const name of ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`]) {
    const text = files[name];
    if (text !== undefined) Object.assign(merged, parseEnv(text));
  }
  return merged;
}

function resolveViteModeEnv(
  mode: string,
  files: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  return mergeViteEnv(mode, files);
}

describe('firebase environment guard', () => {
  it('rejects a staging hostname that is wired to the production project', () => {
    for (const hostname of ['ski-school-staging.web.app', 'ski-school-staging.firebaseapp.com']) {
      expect(() =>
        assertFirebaseEnvironment({
          hostname,
          projectId: PRODUCTION_FIREBASE_PROJECT_ID,
          useEmulators: false,
        })
      ).toThrow(FirebaseEnvironmentGuardError);
    }
  });

  it('rejects a production hostname that is wired to the staging project', () => {
    for (const hostname of ['ski-school-8f3ca.web.app', 'ski-school-8f3ca.firebaseapp.com']) {
      expect(() =>
        assertFirebaseEnvironment({
          hostname,
          projectId: STAGING_FIREBASE_PROJECT_ID,
          useEmulators: false,
        })
      ).toThrow(FirebaseEnvironmentGuardError);
    }
  });

  it('accepts the production custom domain only with the production project', () => {
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'carve.academy',
        projectId: PRODUCTION_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).not.toThrow();
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'carve.academy',
        projectId: STAGING_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).toThrow(FirebaseEnvironmentGuardError);
  });

  it('keeps the existing Firebase Hosting production hosts allowed', () => {
    for (const hostname of [
      'ski-school-8f3ca.web.app',
      'ski-school-8f3ca.firebaseapp.com',
      'carveacademy.web.app',
      'carveacademy.firebaseapp.com',
    ]) {
      expect(() =>
        assertFirebaseEnvironment({
          hostname,
          projectId: PRODUCTION_FIREBASE_PROJECT_ID,
          useEmulators: false,
        })
      ).not.toThrow();
    }
  });

  it('rejects localhost when the Firebase project is production', () => {
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'localhost',
        projectId: PRODUCTION_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).toThrow(FirebaseEnvironmentGuardError);
  });

  it('allows localhost when the Firebase project is staging', () => {
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'localhost',
        projectId: STAGING_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).not.toThrow();
  });

  it('allows local hosts when Firebase emulator routing is explicitly enabled', () => {
    expect(() =>
      assertFirebaseEnvironment({
        hostname: '127.0.0.1',
        projectId: PRODUCTION_FIREBASE_PROJECT_ID,
        useEmulators: true,
      })
    ).not.toThrow();
  });

  it('allows the matching project on each hosting hostname', () => {
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'ski-school-staging.web.app',
        projectId: STAGING_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).not.toThrow();
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'ski-school-8f3ca.firebaseapp.com',
        projectId: PRODUCTION_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).not.toThrow();
  });
});

describe('public home flag per build mode', () => {
  const read = (name: string) => parseEnv(readFileSync(resolve(repoRoot, name), 'utf8'));

  it('is the only thing the tracked production mode file sets', () => {
    expect(read('.env.production')).toEqual({ VITE_PUBLIC_HOME_READ_MODEL: 'true' });
  });

  it('reaches production builds only', () => {
    const files = {
      '.env': '',
      '.env.production': readFileSync(resolve(repoRoot, '.env.production'), 'utf8'),
    };
    expect(mergeViteEnv('production', files).VITE_PUBLIC_HOME_READ_MODEL).toBe('true');
    for (const mode of ['staging', 'development', 'e2e', 'test'])
      expect(mergeViteEnv(mode, files).VITE_PUBLIC_HOME_READ_MODEL).toBeUndefined();
    expect(read('.env.e2e').VITE_PUBLIC_HOME_READ_MODEL).toBeUndefined();
  });

  it('keeps every script on the mode it is meant for', () => {
    const { scripts } = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
    expect(scripts['build:prod']).toContain('--mode production');
    expect(scripts['build:staging']).toContain('--mode staging');
    expect(scripts.dev).toContain('--mode staging');
    expect(scripts['build:e2e']).toContain('--mode e2e');
  });
});

describe('vite firebase env resolution', () => {
  it('lets a mode file override a production .env', () => {
    const development = mergeViteEnv('development', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\nVITE_FIREBASE_MEASUREMENT_ID=G-PROD\n',
      '.env.development':
        'VITE_FIREBASE_PROJECT_ID=ski-school-staging\nVITE_FIREBASE_MEASUREMENT_ID=\n',
    });
    const staging = mergeViteEnv('staging', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
      '.env.staging': 'VITE_FIREBASE_PROJECT_ID=ski-school-staging\n',
    });
    const production = mergeViteEnv('production', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
      '.env.development': 'VITE_FIREBASE_PROJECT_ID=ski-school-staging\n',
    });

    expect(development.VITE_FIREBASE_PROJECT_ID).toBe(STAGING_FIREBASE_PROJECT_ID);
    expect(development.VITE_FIREBASE_MEASUREMENT_ID).toBe('');
    expect(staging.VITE_FIREBASE_PROJECT_ID).toBe(STAGING_FIREBASE_PROJECT_ID);
    expect(production.VITE_FIREBASE_PROJECT_ID).toBe(PRODUCTION_FIREBASE_PROJECT_ID);
  });

  it('development mode overrides a production base and rejects a missing local override', () => {
    const env = resolveViteModeEnv('development', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
      '.env.development': 'VITE_FIREBASE_PROJECT_ID=ski-school-staging\n',
    });
    expect(env.VITE_FIREBASE_PROJECT_ID).toBe(STAGING_FIREBASE_PROJECT_ID);
    expect(env.VITE_USE_FIREBASE_EMULATORS ?? 'false').toBe('false');
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'localhost',
        projectId: env.VITE_FIREBASE_PROJECT_ID,
        useEmulators: env.VITE_USE_FIREBASE_EMULATORS === 'true',
      })
    ).not.toThrow();

    const missingOverride = resolveViteModeEnv('development', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
    });
    expect(missingOverride.VITE_FIREBASE_PROJECT_ID).toBe(PRODUCTION_FIREBASE_PROJECT_ID);
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'localhost',
        projectId: missingOverride.VITE_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).toThrow(FirebaseEnvironmentGuardError);
  });

  it('staging mode resolves to the staging project without enabling emulators', () => {
    const env = resolveViteModeEnv('staging', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
      '.env.staging': 'VITE_FIREBASE_PROJECT_ID=ski-school-staging\n',
    });
    expect(env.VITE_FIREBASE_PROJECT_ID).toBe(STAGING_FIREBASE_PROJECT_ID);
    expect(env.VITE_USE_FIREBASE_EMULATORS ?? 'false').toBe('false');
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'localhost',
        projectId: env.VITE_FIREBASE_PROJECT_ID,
        useEmulators: env.VITE_USE_FIREBASE_EMULATORS === 'true',
      })
    ).not.toThrow();

    const missingStagingConfig = resolveViteModeEnv('staging', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
    });
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'localhost',
        projectId: missingStagingConfig.VITE_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).toThrow(FirebaseEnvironmentGuardError);
  });

  it('production mode resolves to production with emulators disabled', () => {
    const env = resolveViteModeEnv('production', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
    });
    expect(env.VITE_FIREBASE_PROJECT_ID).toBe(PRODUCTION_FIREBASE_PROJECT_ID);
    expect(env.VITE_USE_FIREBASE_EMULATORS ?? 'false').toBe('false');
    expect(() =>
      assertFirebaseEnvironment({
        hostname: 'ski-school-8f3ca.web.app',
        projectId: env.VITE_FIREBASE_PROJECT_ID,
        useEmulators: env.VITE_USE_FIREBASE_EMULATORS === 'true',
      })
    ).not.toThrow();
  });

  it('e2e mode uses the isolated emulator project and requires emulator routing', async () => {
    const e2eEnvFile = readFileSync(resolve(repoRoot, '.env.e2e'), 'utf8');
    const env = resolveViteModeEnv('e2e', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\nVITE_USE_FIREBASE_EMULATORS=false\n',
      '.env.e2e': e2eEnvFile,
    });
    expect(env.VITE_USE_FIREBASE_EMULATORS).toBe('true');
    expect(env.VITE_FIREBASE_PROJECT_ID).toBe(E2E_PROJECT_ID);
    expect(() =>
      assertFirebaseEnvironment({
        hostname: '127.0.0.1',
        projectId: env.VITE_FIREBASE_PROJECT_ID,
        useEmulators: env.VITE_USE_FIREBASE_EMULATORS === 'true',
      })
    ).not.toThrow();
    expect(() =>
      assertFirebaseEnvironment({
        hostname: '127.0.0.1',
        projectId: env.VITE_FIREBASE_PROJECT_ID,
        useEmulators: false,
      })
    ).toThrow(FirebaseEnvironmentGuardError);

    const packageJson = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(packageJson.scripts['test:e2e']).toBe(
      'node scripts/runManifestTests.mjs --group e2e --profile e2e'
    );
    const { spawn } = await captureE2ERunner(['--project=chromium'], {
      GCLOUD_PROJECT: PRODUCTION_FIREBASE_PROJECT_ID,
    });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [
        resolve(repoRoot, 'node_modules/firebase-tools/lib/bin/firebase.js'),
        'emulators:exec',
        '--project',
        E2E_PROJECT_ID,
        '--only',
        'auth,firestore,functions,storage',
        'node scripts/runE2E.mjs --playwright',
      ],
      expect.objectContaining({
        cwd: fileURLToPath(new URL('../', pathToFileURL(resolve(repoRoot, 'scripts/runE2E.mjs')))),
        env: expect.objectContaining({
          CARVE_E2E_PLAYWRIGHT_ARGS: JSON.stringify(['--project=chromium']),
        }),
      })
    );
    const emulatorEnv = {
      GCLOUD_PROJECT: E2E_PROJECT_ID,
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9299',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199',
      CARVE_E2E_PLAYWRIGHT_ARGS: JSON.stringify(['--project=chromium']),
    };
    const { spawn: playwrightSpawn } = await captureE2ERunner(['--playwright'], emulatorEnv);
    expect(playwrightSpawn).toHaveBeenCalledTimes(1);
    expect(playwrightSpawn).toHaveBeenCalledWith(
      process.execPath,
      [resolve(repoRoot, 'node_modules/@playwright/test/cli.js'), 'test', '--project=chromium'],
      expect.objectContaining({ env: emulatorEnv })
    );
    for (const unsafeEnv of [
      {},
      { ...emulatorEnv, GCLOUD_PROJECT: PRODUCTION_FIREBASE_PROJECT_ID },
      { ...emulatorEnv, FIRESTORE_EMULATOR_HOST: '' },
    ]) {
      await expect(captureE2ERunner(['--playwright'], unsafeEnv)).rejects.toThrow(
        'Run E2E through npm run test:e2e with the demo emulators.'
      );
    }
  });

  it('configures loopback Playwright servers and supports disabling live fixtures', async () => {
    vi.stubEnv('CARVE_TEST_HOSTING', 'false');
    vi.stubEnv('CARVE_E2E_PREVIEW_PORT', '15173');
    vi.stubEnv('CARVE_E2E_LIVE_PORT', '15174');
    vi.stubEnv('CARVE_E2E_LIVE_FIXTURES', undefined);
    try {
      vi.resetModules();
      const { default: playwrightConfig } = await import('../../playwright.config');
      const preview = expect.objectContaining({
        command: expect.stringMatching(
          /\s+preview --mode e2e --outDir \.scratch\/e2e-app --host 127\.0\.0\.1 --port 15173 --strictPort$/
        ),
        url: 'http://127.0.0.1:15173',
        reuseExistingServer: false,
      });
      expect(playwrightConfig.webServer).toEqual([
        preview,
        expect.objectContaining({
          command: expect.stringMatching(
            /\s+--mode e2e --config e2e\/vite\.live\.config\.ts --host 127\.0\.0\.1 --port 15174 --strictPort$/
          ),
          url: 'http://127.0.0.1:15174/__e2e/cabinet-ready',
          reuseExistingServer: false,
        }),
      ]);

      vi.stubEnv('CARVE_E2E_LIVE_FIXTURES', 'false');
      vi.resetModules();
      const { default: previewOnlyConfig } = await import('../../playwright.config');
      expect(previewOnlyConfig.webServer).toEqual([preview]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 15_000);

  it.each([
    {
      argv: [],
      stages: [
        'emulator-startup:start',
        'emulator-lifecycle:heartbeat',
        'emulator-lifecycle:spawn',
        'emulator-lifecycle:exit',
        ...(process.platform === 'win32' ? [] : ['process-tree:cleanup']),
        'emulator-shutdown:end',
      ],
    },
    {
      argv: ['--playwright'],
      stages: [
        'emulator-startup:ready',
        'playwright:start',
        'playwright:spawn',
        'playwright:exit',
        'playwright:end',
        'emulator-shutdown:start',
      ],
    },
  ])('executes real diagnostic dependencies for runner args $argv', async ({ argv, stages }) => {
    const directory = resolve(repoRoot, '.scratch/e2e-diagnostics-test');
    const result = await captureE2ERunner(argv, {
      GCLOUD_PROJECT: E2E_PROJECT_ID,
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9299',
      FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199',
      CARVE_E2E_DIAGNOSTICS_DIR: directory,
    });
    const events = result.files.get(resolve(directory, `events-${process.pid}.jsonl`));
    expect(events).toBeDefined();
    expect(
      events!
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).stage)
    ).toEqual(stages);
    expect(result.exitCode).toBe(0);
    if (argv.length === 0) {
      expect(result.diagnosticInterval).toHaveBeenCalledWith(expect.any(Function), 15_000);
      expect(result.clearDiagnosticInterval).toHaveBeenCalledWith(
        result.diagnosticInterval.mock.results[0].value
      );
    }
  });

  it('models POSIX child cleanup without accessing the real process table or sending signals', async () => {
    const directory = resolve(repoRoot, '.scratch/e2e-posix-diagnostics-test');
    const result = await captureE2ERunner(
      [],
      { CARVE_E2E_DIAGNOSTICS_DIR: directory },
      0,
      false,
      {},
      'linux'
    );
    expect(result.exitCode).toBe(0);
    expect(result.kill).toHaveBeenCalledExactlyOnceWith(-12345, 'SIGKILL');
    const events = result.files
      .get(resolve(directory, `events-${process.pid}.jsonl`))!
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).stage);
    expect(events).toEqual([
      'emulator-startup:start',
      'emulator-lifecycle:heartbeat',
      'emulator-lifecycle:spawn',
      'emulator-lifecycle:exit',
      'process-tree:cleanup',
      'emulator-shutdown:end',
    ]);
  });

  it('captures separate redacted emulator streams and preserves a failing exit code', async () => {
    const directory = resolve(repoRoot, '.scratch/test-manifest/runner-log-test');
    const result = await captureE2ERunner([], { CARVE_MANIFEST_RUN_DIR: directory }, 7, false, {
      stdout: ['Functions ready\nGUEST_ACTION_TOKEN_', 'SECRET=private-value\n'],
      stderr: ['Function failed\n'],
    });
    expect(result.exitCode).toBe(7);
    expect(result.files.get(resolve(directory, 'emulator-12345.stdout.log'))).toBe(
      'Functions ready\n[redacted sensitive emulator output]\n'
    );
    expect(result.files.get(resolve(directory, 'emulator-12345.stderr.log'))).toBe(
      'Function failed\n'
    );
  });

  it('captures bounded anonymous emulator counts through Admin', async () => {
    const result = await captureE2ERunner(
      ['--snapshot', '--output=.scratch/e2e-diagnostics-test'],
      {
        GCLOUD_PROJECT: E2E_PROJECT_ID,
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9299',
        FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199',
        CARVE_E2E_PLAYWRIGHT_ARGS: JSON.stringify(['--output=.scratch/e2e-diagnostics-test']),
      },
      1
    );
    expect(result.exitCode).toBeUndefined();
    expect(result.fetch).not.toHaveBeenCalled();
    expect(result.initializeApp).toHaveBeenCalledWith(
      { projectId: E2E_PROJECT_ID },
      'e2e-failure-diagnostics'
    );
    expect(result.db.settings).toHaveBeenCalledWith({ host: '127.0.0.1:8080', ssl: false });
    expect(result.db.collection.mock.calls.map(([name]) => name)).toEqual([
      'participants',
      'course_enrollments',
      'courses',
    ]);
    expect(result.query.select.mock.calls).toEqual([[], [], []]);
    expect(result.query.limit.mock.calls).toEqual([[101], [101], [101]]);
    expect(result.deleteApp).toHaveBeenCalledTimes(1);
    expect(result.db.terminate).toHaveBeenCalledTimes(1);
    const saved = result.files.get(
      resolve(repoRoot, '.scratch/e2e-diagnostics-test/emulator-firestore-failure.json')
    );
    expect(JSON.parse(saved!)).toEqual({
      projectId: E2E_PROJECT_ID,
      collections: {
        participants: { documentCount: 100, truncated: true },
        course_enrollments: { documentCount: 100, truncated: true },
        courses: { documentCount: 100, truncated: true },
      },
    });
  });

  it('closes Admin when diagnostics fail without logging SDK error details', async () => {
    const result = await captureE2ERunner(
      ['--snapshot'],
      {
        GCLOUD_PROJECT: E2E_PROJECT_ID,
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9299',
        FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199',
      },
      7,
      true
    );
    expect(result.exitCode).toBe(1);
    expect(result.deleteApp).toHaveBeenCalledTimes(1);
    expect(result.db.terminate).toHaveBeenCalledTimes(1);
    expect(result.diagnosticConsole.error).toHaveBeenCalledWith(
      'Emulator diagnostic snapshot failed.'
    );
    expect(result.fetch).not.toHaveBeenCalled();
  });

  it('bounds the diagnostic subprocess and preserves the primary Playwright exit code', async () => {
    const result = await captureE2ERunner(
      ['--playwright'],
      {
        GCLOUD_PROJECT: E2E_PROJECT_ID,
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9299',
        FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199',
      },
      7
    );
    expect(result.exitCode).toBe(7);
    expect(result.spawn).toHaveBeenCalledTimes(2);
    expect(result.spawn.mock.calls[1][1]).toEqual([
      resolve(repoRoot, 'scripts/runE2E.mjs'),
      '--snapshot',
    ]);
    expect(result.diagnosticTimer).toHaveBeenCalledWith(expect.any(Function), 15_000);
    expect(result.clearDiagnosticTimer).toHaveBeenCalledWith(1);
    expect(result.diagnosticConsole.error).toHaveBeenCalledWith(
      'Emulator diagnostic snapshot failed; preserving the Playwright exit code.'
    );
  });

  it('rejects unsafe snapshot environments before initializing Admin', async () => {
    for (const env of [
      { GCLOUD_PROJECT: PRODUCTION_FIREBASE_PROJECT_ID, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
      { GCLOUD_PROJECT: E2E_PROJECT_ID, FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' },
      { GCLOUD_PROJECT: E2E_PROJECT_ID, FIRESTORE_EMULATOR_HOST: '' },
    ]) {
      const result = await captureE2ERunner(['--snapshot'], env);
      expect(result.exitCode).toBe(1);
      expect(result.initializeApp).not.toHaveBeenCalled();
    }
  });

  it('npm run dev uses the staging mode instead of the ignored development config', () => {
    const packageJson = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(packageJson.scripts.dev).toBe('vite --mode staging');
    expect(packageJson.scripts.build).toBe('tsc && vite build');
    expect(packageJson.scripts['build:prod']).toBe('tsc && vite build --mode production');

    const resolvedWithoutDevelopmentFile = resolveViteModeEnv('staging', {
      '.env': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
      '.env.development': 'VITE_FIREBASE_PROJECT_ID=ski-school-8f3ca\n',
      '.env.staging': 'VITE_FIREBASE_PROJECT_ID=ski-school-staging\n',
    });
    expect(resolvedWithoutDevelopmentFile.VITE_FIREBASE_PROJECT_ID).toBe(
      STAGING_FIREBASE_PROJECT_ID
    );
    expect(resolvedWithoutDevelopmentFile.VITE_USE_FIREBASE_EMULATORS ?? 'false').toBe('false');
  });

  it('rejects manual deploy scripts that omit an explicit Firebase project', () => {
    const manifests = ['package.json', 'functions/package.json'];
    for (const manifest of manifests) {
      const packageJson = JSON.parse(readFileSync(resolve(repoRoot, manifest), 'utf8')) as {
        scripts?: Record<string, string>;
      };
      for (const [name, command] of Object.entries(packageJson.scripts ?? {})) {
        if (!command.includes('firebase deploy')) continue;
        expect(command, `${manifest} script ${name}`).toMatch(/--project (staging|prod)(?:\s|$)/);
      }
    }
  });
});

describe('E2E harness synchronization and Admin app isolation', () => {
  it('arms a response observer after navigation/form readiness and before submit', async () => {
    const events: string[] = [];
    let releaseNavigation!: () => void;
    const navigation = new Promise<void>((resolve) => {
      releaseNavigation = resolve;
    });
    vi.resetModules();
    vi.doMock('@playwright/test', () => ({
      expect: () => ({
        toBeVisible: async () => {
          events.push('form visible');
        },
        toBeEnabled: async () => {
          events.push('submit enabled');
        },
        toHaveURL: async () => {
          events.push('authenticated');
        },
      }),
    }));
    try {
      const { signInAccount } = await import('../../e2e/fixtures');
      const emailLocator = {};
      const submit = {
        click: async () => {
          events.push('submit');
        },
      };
      const modal = {
        getByPlaceholder: vi.fn((name: string) => ({
          fill: async (value: string) => {
            expect(value).toBe(name === 'Email Address' ? 'fixture@e2e.test' : 'fixture-password');
            events.push(name);
          },
        })),
        getByRole: vi.fn(() => submit),
      };
      const dialog = { filter: vi.fn(() => modal) };
      const page = {
        goto: async () => {
          events.push('navigation');
          await navigation;
        },
        getByRole: vi.fn((role: string) =>
          role === 'dialog'
            ? dialog
            : {
                first: () => ({
                  click: async () => {
                    events.push('open form');
                  },
                }),
              }
        ),
        getByPlaceholder: vi.fn(() => emailLocator),
      };
      const login = signInAccount(
        page as never,
        {
          email: 'fixture@e2e.test',
          password: 'fixture-password',
          expectedPath: '/instructor',
        },
        () => {
          events.push('observer armed');
        }
      );
      expect(events).toEqual(['navigation']);
      releaseNavigation();
      await login;
      expect(page.getByRole.mock.calls).toEqual([
        ['button', { name: 'Sign In', exact: true }],
        ['dialog'],
      ]);
      expect(page.getByPlaceholder).toHaveBeenCalledExactlyOnceWith('Email Address');
      expect(dialog.filter).toHaveBeenCalledExactlyOnceWith({ has: emailLocator });
      expect(modal.getByPlaceholder.mock.calls).toEqual([['Email Address'], ['Password']]);
      expect(modal.getByRole).toHaveBeenCalledExactlyOnceWith('button', {
        name: 'Sign In',
        exact: true,
      });
      expect(events).toEqual([
        'navigation',
        'open form',
        'form visible',
        'Email Address',
        'Password',
        'submit enabled',
        'observer armed',
        'submit',
        'authenticated',
      ]);
    } finally {
      releaseNavigation();
      vi.doUnmock('@playwright/test');
      vi.resetModules();
    }
  });

  for (const wrongDefault of [false, true]) {
    it(
      wrongDefault
        ? 'refuses a non-demo default app before accessing Firestore'
        : 'initializes an isolated default app despite existing named apps and reuses it',
      async () => {
        let defaultApp = wrongDefault
          ? { name: '[DEFAULT]', options: { projectId: 'non-demo-project' } }
          : undefined;
        const db = {};
        const sdk = {
          getApps: () => [{ name: 'prelaunch-auth', options: { projectId: E2E_PROJECT_ID } }],
          getApp: () => {
            if (!defaultApp) throw new Error('No default app');
            return defaultApp;
          },
          initializeApp: vi.fn((options: { projectId: string }) => {
            defaultApp = { name: '[DEFAULT]', options };
            return defaultApp;
          }),
        };
        const getFirestore = vi.fn(() => {
          sdk.getApp();
          return db;
        });
        const previousHost = process.env.FIRESTORE_EMULATOR_HOST;
        vi.resetModules();
        const fakeModule = {
          createRequire: () => (id: string) =>
            id === 'firebase-admin/app'
              ? sdk
              : id === 'firebase-admin/firestore'
                ? { getFirestore }
                : {},
        };
        vi.doMock('node:module', () => ({ ...fakeModule, default: fakeModule }));
        try {
          const { ensureFirestore } = await import('../../e2e/firestore-admin');
          if (wrongDefault) {
            expect(() => ensureFirestore()).toThrow('isolated demo default app');
            expect(getFirestore).not.toHaveBeenCalled();
          } else {
            expect(ensureFirestore()).toBe(db);
            expect(ensureFirestore()).toBe(db);
            expect(sdk.initializeApp).toHaveBeenCalledExactlyOnceWith({
              projectId: E2E_PROJECT_ID,
            });
          }
        } finally {
          if (previousHost === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
          else process.env.FIRESTORE_EMULATOR_HOST = previousHost;
          vi.doUnmock('node:module');
          vi.resetModules();
        }
      }
    );
  }
});
