// CA-OPS-02: the one definition of a valid local environment for a Production release.
// The Deploy Guard (validateCheckout) enforces it before every phase and the planner reports it
// before the owner is asked for a confirmation. Problems name variables and never their values:
// the plan, the terminal and the release journal repeat them.
import manifest from '../productionIdentity.json' with { type: 'json' };

const { project, number, region } = manifest;
const STAGING = 'ski-school-staging';

// Production has two Firebase Web Apps under one project number. The public sites use this one.
// It is a public identifier: every page of the site and /__/firebase/init.json contain it.
export const WEB_APP = { name: 'Ski School', id: '1:782358732601:web:7f4c7ada8007bbcf8712e8' };

const REQUIRED = {
  VITE_FIREBASE_PROJECT_ID: [(v) => v === project, 'is not the Production project'],
  VITE_FIREBASE_MESSAGING_SENDER_ID: [(v) => v === number, 'is not the Production sender'],
  VITE_FIREBASE_APP_ID: [(v) => v === WEB_APP.id, `is not the Web App "${WEB_APP.name}"`],
  VITE_FIREBASE_STORAGE_BUCKET: [
    (v) => v === project + '.firebasestorage.app',
    'is not the Production bucket',
  ],
  // Without these two the client is built with demo values and nobody can sign in.
  VITE_FIREBASE_API_KEY: [() => true],
  VITE_FIREBASE_AUTH_DOMAIN: [() => true],
};

/**
 * @param vite variables that Vite would put into the build (loadHostingEnvironment)
 * @param env  process environment; its variables override every .env file
 */
export function hostingEnvironmentProblems(vite, env = {}) {
  const problems = new Map();
  for (const [name, [valid, reason]] of Object.entries(REQUIRED)) {
    if (!vite[name]) problems.set(name, 'is missing');
    else if (!valid(vite[name])) problems.set(name, reason);
  }
  const functionsRegion = vite.VITE_FIREBASE_FUNCTIONS_REGION;
  if (functionsRegion && functionsRegion !== region)
    problems.set('VITE_FIREBASE_FUNCTIONS_REGION', 'is not the Production region');
  const database = vite.VITE_FIREBASE_DATABASE_ID;
  if (database && database !== '(default)')
    problems.set('VITE_FIREBASE_DATABASE_ID', 'is not the Production database');
  for (const [name, value] of Object.entries(vite))
    if (value.includes(STAGING)) problems.set(name, 'points to Staging');
  if (vite.VITE_USE_FIREBASE_EMULATORS === 'true')
    problems.set('VITE_USE_FIREBASE_EMULATORS', 'enables emulators');
  return [...problems].map(
    ([name, reason]) =>
      name + ' ' + reason + (env[name] === undefined ? '' : ' (set in the shell, not in a file)')
  );
}

/** Node sends requests, and the owner's token with them, to a server whose identity it did not check. */
export const tlsVerificationDisabled = (env) => env.NODE_TLS_REJECT_UNAUTHORIZED === '0';

/** Process variables that could redirect or weaken any Production release, Hosting or not. */
export function shellEnvironmentProblems(env) {
  const problems = [
    'GCLOUD_PROJECT',
    'GOOGLE_CLOUD_PROJECT',
    'FIREBASE_PROJECT',
    'VITE_FIREBASE_PROJECT_ID',
  ]
    .filter((name) => env[name] && env[name] !== project)
    .map((name) => 'ambiguous project ' + name);
  const unsafe = [
    'FIREBASE_CONFIG',
    'FIREBASE_CLI_EXPERIMENTS',
    'FIREBASE_EMULATOR_HUB',
    'CARVE_STAGING_FUNCTIONS_GUARD',
  ].filter((name) => env[name]);
  if (env.VITE_USE_FIREBASE_EMULATORS === 'true') unsafe.push('VITE_USE_FIREBASE_EMULATORS');
  if (tlsVerificationDisabled(env)) unsafe.push('NODE_TLS_REJECT_UNAUTHORIZED');
  return [...problems, ...unsafe.map((name) => 'unsafe release environment ' + name)];
}

export const SHELL_ENVIRONMENT_HELP =
  'Unset the shell variables named in RELEASE_ENVIRONMENT, or open a new terminal, then plan again.';

export const HOSTING_ENVIRONMENT_HELP = [
  'Restore the Production web config, then plan again:',
  '1. npx firebase apps:list WEB --project prod — find the App ID of "' + WEB_APP.name + '".',
  '2. npx firebase apps:sdkconfig WEB <App ID> --project prod — copy the values into .env.production.local.',
  '3. Unset VITE_* variables in the shell: they override every .env file.',
  'Details: docs/operations/ca-ops-01-production-release.md, section 16.',
  'Releases without Hosting do not need it: deploy:functions:prod, deploy:rules:prod, deploy:indexes:prod.',
];
