import { resolve } from 'node:path';
import { INITIAL_JS_LIMIT_KIB, measureInitialLoad } from './initialLoad.mjs';

const kib = (bytes) => (bytes / 1024).toFixed(1);
const load = await measureInitialLoad(resolve(process.argv[2] ?? 'dist'));
console.log(
  `Initial JavaScript: ${kib(load.gzip)} KiB gzip of ${INITIAL_JS_LIMIT_KIB} ` +
    `(${kib(load.raw)} raw, ${kib(load.brotli)} Brotli)\n${load.files.map((file) => `  ${file}`).join('\n')}`
);
if (load.gzip > INITIAL_JS_LIMIT_KIB * 1024) {
  console.error(
    'The public home page downloads too much code. Load the new part on demand, see docs/performance/ca-perf-04-bundle-optimization.md.'
  );
  process.exitCode = 1;
}
if (load.lateTexts.length > 0) {
  console.error(
    `These texts are used by the first screen but are not in locales/*.home.ts: ${load.lateTexts.join(', ')}`
  );
  process.exitCode = 1;
}
