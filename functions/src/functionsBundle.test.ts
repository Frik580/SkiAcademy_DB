import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, SourceMap } from 'node:module';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('./deploymentProvenanceBootstrap', () => ({}));
import * as functions from './index';
import { locateSources, type SourceMapFile } from './observability/sourceMappedStacks';

const functionsRoot = resolve(__dirname, '..');
const { buildBundle } = createRequire(import.meta.url)('../scripts/bundleFunctions.cjs');
// Fresh CI checkouts have no generated provenance module until the build.
const provenance = {
  name: 'test-provenance',
  setup(build: {
    onResolve(
      filter: object,
      resolve: (args: { path: string; resolveDir: string }) => object
    ): void;
    onLoad(filter: object, load: () => object): void;
  }) {
    build.onResolve({ filter: /generated\/deploymentProvenance$/ }, (args) => ({
      path: resolve(args.resolveDir, `${args.path}.ts`),
    }));
    build.onLoad({ filter: /generated[\\/]deploymentProvenance\.ts$/ }, () => ({
      loader: 'ts',
      contents: `export const BAKED_DEPLOYMENT_PROVENANCE = { commitSha: '${'c'.repeat(40)}', buildTimestamp: '2026-12-12T01:00:00.000Z', dirty: false };`,
    }));
  },
};
interface Bundle {
  files: Record<string, string>;
  metafile: { inputs: Record<string, { imports: { path: string; external?: boolean }[] }> };
}
const build = (plugins = [provenance]): Promise<Bundle> => buildBundle({ plugins });

/** Runs a script next to the bundle, in its own process as in a container. */
const run = (script: string, directory: string) =>
  JSON.parse(
    execFileSync(process.execPath, ['-e', script, join(directory, 'index.js')], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GCLOUD_PROJECT: 'demo-ski-school-e2e',
        FIREBASE_CONFIG: '{"projectId":"demo-ski-school-e2e"}',
        GUEST_ACTION_TOKEN_SECRET: 'secret',
      },
    })
      .trim()
      .split('\n')
      .at(-1)!
  );

describe('Functions bundle', () => {
  let bundle: Bundle;
  let directory: string;
  beforeAll(async () => {
    bundle = await build();
    // Inside functions/, so that the external packages are found.
    mkdirSync(join(functionsRoot, '.scratch'), { recursive: true });
    directory = mkdtempSync(join(functionsRoot, '.scratch', 'bundle-'));
    for (const [name, text] of Object.entries(bundle.files))
      writeFileSync(join(directory, name), text);
  }, 60_000);
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('does not depend on the machine, its paths or the previous build', async () => {
    expect((await build()).files).toEqual(bundle.files);
    const map = JSON.parse(bundle.files['functions.js.map']) as SourceMapFile;
    for (const source of map.sources) expect(source).toMatch(/^\.\.\/[^\\]+$/);
    for (const text of Object.values(bundle.files)) expect(text).not.toContain(functionsRoot);
  }, 60_000);

  it('contains only the chosen packages and leaves Firebase and sharp outside', () => {
    const packages = new Set(
      Object.keys(bundle.metafile.inputs).flatMap(
        (path) => /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1] ?? []
      )
    );
    expect([...packages].sort()).toEqual(['@noble/hashes', 'zod']);
    const external = Object.values(bundle.metafile.inputs)
      .flatMap(({ imports }) => imports)
      .filter((item) => item.external && !item.path.startsWith('node:'))
      .map(({ path }) => path.split('/')[0]);
    expect(external).toEqual(
      expect.arrayContaining(['firebase-admin', 'firebase-functions', 'sharp'])
    );
  });

  it('loads the handler of every Function, and sharp only where it is used', () => {
    const result = run(
      `const entry = process.argv[1];
       const own = require('node:path').dirname(entry);
       const isSharp = (key) => /node_modules[\\\\/]sharp[\\\\/]/.test(key);
       const loaded = {};
       (async () => {
         const names = Object.keys(require(entry));
         const idle = Object.keys(require.cache).some(isSharp);
         for (const name of names) {
           process.env.FUNCTION_TARGET = name;
           for (const key of Object.keys(require.cache))
             if (key.startsWith(own) || isSharp(key)) delete require.cache[key];
           require(entry);
           await new Promise((done) => setTimeout(done, 10));
           loaded[name] = Object.keys(require.cache).some(isSharp);
         }
         console.log(JSON.stringify({ idle, loaded }));
         process.exit(0);
       })();`,
      directory
    );
    // A handler that fails to load rejects without a listener and ends the process.
    expect(Object.keys(result.loaded).sort()).toEqual(Object.keys(functions).sort());
    expect(Object.keys(result.loaded)).toHaveLength(67);
    expect(result.idle).toBe(false);
    expect(result.loaded.optimizeImage).toBe(true);
    expect(result.loaded.queryLessonBookingReadModels).toBe(false);
  }, 60_000);

  it('reports source files in a stack', () => {
    const { stack } = run(
      `require(process.argv[1]).executeCanonicalCommand
         .run({ data: {}, rawRequest: { headers: {} } })
         .catch((error) => { console.log(JSON.stringify({ stack: error.stack })); process.exit(0); });`,
      directory
    );
    expect(stack).toMatch(/src[\\/]security[\\/]requestAdmission\.ts:\d+:\d+/);
    expect(stack).toMatch(/src[\\/]index\.ts:\d+:\d+/);
    expect(stack).not.toContain('functions.js');
  }, 60_000);

  it('keeps the code of Node.js errors in the header of a stack', () => {
    const { header } = run(
      `require(process.argv[1]);
       try { Buffer.alloc('x'); } catch (error) {
         console.log(JSON.stringify({ header: error.stack.split('\\n')[0] }));
         process.exit(0);
       }`,
      directory
    );
    expect(header).toMatch(/^TypeError \[ERR_INVALID_ARG_TYPE\]: The "size" argument/);
  }, 60_000);

  it('finds the same sources as the source map reader of Node.js', () => {
    const map = JSON.parse(bundle.files['functions.js.map']);
    const reference = new SourceMap(map);
    const lines = bundle.files['functions.js'].split('\n');
    const positions = lines.flatMap((text, index) =>
      Array.from({ length: text ? 60 : 0 }, (_, step) => ({
        line: index + 1,
        column: 1 + Math.floor((text.length * step) / 60),
      }))
    );
    const expected = positions.map(({ line, column }) => {
      const entry = reference.findEntry(line - 1, column - 1) as {
        generatedLine?: number;
        originalSource?: string;
        originalLine: number;
        originalColumn: number;
      };
      return entry.originalSource === undefined || entry.generatedLine !== line - 1
        ? undefined
        : `${entry.originalSource}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
    });
    expect(expected.filter(Boolean).length).toBeGreaterThan(1000);
    expect(locateSources(map, positions)).toEqual(expected);
  }, 60_000);
});
