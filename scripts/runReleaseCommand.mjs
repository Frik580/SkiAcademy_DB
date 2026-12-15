import { pathToFileURL } from 'node:url';
import { runRelease } from './deploymentRelease.mjs';

export function runReleaseCommand(argv, options) {
  return runRelease(argv.length === 3 ? argv[2] : null, options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outcome = await runReleaseCommand(process.argv);
  if (outcome.error === 'invalid-release-key') {
    console.error(
      'Expected hosting:staging, hosting:prod, full:prod, completion:prod, rules:prod, functions:staging, or functions:prod'
    );
  }
  if (outcome.report) console.error(JSON.stringify(outcome.report));
  process.exitCode = outcome.exitCode ?? 1;
}
