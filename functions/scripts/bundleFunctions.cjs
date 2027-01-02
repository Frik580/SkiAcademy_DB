// CA-PERF-08: one file with the code of all Functions, for a faster container start.
//
// A container spends its start opening hundreds of small modules. Here the Functions code,
// shared-domain and the packages in BUNDLED become one file. The Firebase SDK and native
// packages stay in node_modules: inside the bundle the SDK adds about 40 MB to every container.
// Handlers are still loaded by import(), so a container runs only its own handler.
//
// `tsc` keeps writing functions/lib for the maintenance scripts. Firebase runs lib/bundle.
const fs = require('node:fs');
const path = require('node:path');

const functionsRoot = path.resolve(__dirname, '..');
const sharedDomain = path.resolve(functionsRoot, '..', 'packages', 'shared-domain', 'src');
const outputDirectory = path.join(functionsRoot, 'lib', 'bundle');
const BUNDLED = ['@noble/hashes', 'zod'];
const EXTERNAL = ['firebase-admin', 'firebase-functions', 'sharp'];
const SHARED = '@ski-academy/shared-domain';

const packageOf = (specifier) =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

// Every package is an explicit decision, and its version comes from functions/package-lock.json.
const packages = {
  name: 'functions-packages',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (path.isAbsolute(args.path) || args.path.startsWith('node:')) return undefined;
      if (
        args.pluginData?.resolving ||
        args.importer.includes(`${path.sep}node_modules${path.sep}`)
      )
        return undefined;
      const name = packageOf(args.path);
      if (name === SHARED) {
        // Its CommonJS build would copy about 1500 exports into every importing module.
        const module = args.path.slice(SHARED.length + 1) || 'index';
        return { path: path.join(sharedDomain, `${module}.ts`) };
      }
      if (EXTERNAL.includes(name)) return { path: args.path, external: true };
      if (BUNDLED.includes(name))
        return build.resolve(args.path, {
          kind: args.kind,
          resolveDir: functionsRoot,
          pluginData: { resolving: true },
        });
      if (require('node:module').isBuiltin(args.path)) return undefined;
      return {
        errors: [
          { text: `${args.path}: add the package to BUNDLED or EXTERNAL in bundleFunctions.cjs` },
        ],
      };
    });
  },
};

const common = {
  absWorkingDir: functionsRoot,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  // Names stay readable in stacks. Without the whitespace a container holds 10 MB less.
  minifyWhitespace: true,
  legalComments: 'none',
  logLevel: 'warning',
};

/** Builds in memory. The result depends only on the sources, not on the machine or its paths. */
async function buildBundle({ plugins = [] } = {}) {
  const esbuild = require('esbuild');
  const [functions, entry] = await Promise.all([
    esbuild.build({
      ...common,
      entryPoints: ['src/index.ts'],
      outfile: 'lib/bundle/functions.js',
      plugins: [...plugins, packages],
      sourcemap: true,
      sourcesContent: false,
      metafile: true,
      write: false,
    }),
    esbuild.build({
      ...common,
      stdin: {
        contents: [
          "import { installSourceMappedStacks } from './src/observability/sourceMappedStacks';",
          "installSourceMappedStacks(require.resolve('./functions.js'));",
          "module.exports = require('./functions.js');",
        ].join('\n'),
        resolveDir: functionsRoot,
        sourcefile: 'bundleEntry.js',
      },
      external: ['./functions.js'],
      outfile: 'lib/bundle/index.js',
      write: false,
    }),
  ]);
  const files = Object.fromEntries(
    [...functions.outputFiles, ...entry.outputFiles].map((file) => [
      path.basename(file.path),
      file.text,
    ])
  );
  return { files, metafile: functions.metafile };
}

async function main() {
  // `--clean` starts the build: a failure in any step must not leave the previous bundle.
  fs.rmSync(outputDirectory, { recursive: true, force: true });
  if (process.argv.includes('--clean')) return;
  const { files } = await buildBundle();
  fs.mkdirSync(outputDirectory, { recursive: true });
  for (const [name, text] of Object.entries(files))
    fs.writeFileSync(path.join(outputDirectory, name), text);
  const size = (Buffer.byteLength(files['functions.js']) / 1024 / 1024).toFixed(1);
  console.log(`Functions bundle: ${size} MB`);
}

module.exports = { buildBundle };
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
