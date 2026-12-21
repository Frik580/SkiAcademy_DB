import {
  PUBLIC_HOME_PATH,
  PUBLIC_HOME_SCHEMA_VERSION,
  PublicHomeCourseDetailsSchema,
  PublicHomeSchema,
} from '@ski-academy/shared-domain';
import type { Firestore } from 'firebase-admin/firestore';
import { buildPublicHomeCandidate, type PublicHomeExclusion } from './publicHomeProjection';
import {
  readPublicHomeState,
  rebuildPublicHome,
  setPublicHomeEnabled,
} from './publicHomePublisher';

const STAGING_PROJECT = 'ski-school-staging';
const PRODUCTION_PROJECT = 'ski-school-8f3ca';
const EMULATOR_PROJECT = 'demo-ski-school-e2e';
const AUTOMATION_KEYS = ['CI', 'GITHUB_ACTIONS', 'CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT'];

export type PublicHomeOperatorMode = 'plan' | 'rebuild' | 'disable' | 'enable';

export interface PublicHomeOperatorCommand {
  readonly mode: PublicHomeOperatorMode;
  readonly projectId: string;
  /** Production writes need the owner to type this text in a terminal. */
  readonly confirmation?: string;
}

const USAGE =
  'Usage: publicHomeCli [plan|rebuild|disable|enable] --project <id> [--apply]\n' +
  'Without --apply every mode only reads and prints the plan.';

/** Reads by default. A write needs an explicit project and an explicit --apply. */
export function parsePublicHomeOperatorCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  interactive: boolean
): PublicHomeOperatorCommand {
  const args = [...argv];
  const requested = args[0]?.startsWith('--') || !args.length ? 'plan' : args.shift()!;
  if (!['plan', 'rebuild', 'disable', 'enable'].includes(requested)) throw new Error(USAGE);
  const mode = requested as PublicHomeOperatorMode;
  let projectId: string | undefined;
  let apply = false;
  while (args.length) {
    const flag = args.shift();
    if (flag === '--project' && !projectId) projectId = args.shift();
    else if (flag === '--apply' && !apply) apply = true;
    else throw new Error(USAGE);
  }
  if (!projectId) throw new Error(`An explicit --project is required.\n${USAGE}`);
  if (!apply || mode === 'plan') {
    assertOperatorTarget(projectId, env);
    return { mode: 'plan', projectId };
  }
  const confirmation = operatorWriteConfirmation(mode, projectId, env, interactive);
  return { mode, projectId, ...(confirmation ? { confirmation } : {}) };
}

/** Shared by the operator commands: the project is explicit and matches the environment. */
export function assertOperatorTarget(projectId: string, env: NodeJS.ProcessEnv): void {
  if (![STAGING_PROJECT, PRODUCTION_PROJECT, EMULATOR_PROJECT].includes(projectId)) {
    throw new Error(`Unknown project ${projectId}`);
  }
  for (const key of ['GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT']) {
    if (env[key] && env[key] !== projectId) {
      throw new Error(`${key} points to another project`);
    }
  }
  if (Boolean(env.FIRESTORE_EMULATOR_HOST) !== (projectId === EMULATOR_PROJECT)) {
    throw new Error('The emulator host and the project do not match');
  }
}

/** The text the owner types before a Production write; undefined for other projects. */
export function operatorWriteConfirmation(
  mode: string,
  projectId: string,
  env: NodeJS.ProcessEnv,
  interactive: boolean
): string | undefined {
  assertOperatorTarget(projectId, env);
  if (projectId !== PRODUCTION_PROJECT) return undefined;
  if (!interactive || AUTOMATION_KEYS.some((key) => env[key])) {
    throw new Error('A Production write needs the owner in an interactive terminal');
  }
  return `${mode.toUpperCase()} ${PRODUCTION_PROJECT}`;
}

export interface PublicHomePlan {
  readonly enabled: boolean;
  readonly publishedRevision: number | null;
  readonly sourceDocuments: { readonly courses: number; readonly instructors: number };
  readonly courses: number;
  readonly instructors: number;
  readonly homeBytes: number;
  readonly maxDetailsBytes: number;
  readonly limit: string | null;
  readonly nearLimit: boolean;
  readonly schemaValid: boolean;
  /** Published items whose source is not LIVE. Must always be empty. */
  readonly scopeViolations: readonly string[];
  readonly homeChanged: boolean;
  readonly detailsToWrite: number;
  readonly detailsToDelete: number;
  readonly excluded: readonly { readonly path: string; readonly reason: PublicHomeExclusion }[];
}

/** Read-only. Shows what a rebuild would publish and every item it leaves out. */
export async function planPublicHome(firestore: Firestore): Promise<PublicHomePlan> {
  const [candidate, state, home] = await Promise.all([
    buildPublicHomeCandidate(firestore),
    readPublicHomeState(firestore),
    firestore.doc(PUBLIC_HOME_PATH).get(),
  ]);
  const service = {
    schemaVersion: PUBLIC_HOME_SCHEMA_VERSION,
    revision: 1,
    updatedAt: candidate.sourceReadTime,
  };
  const paths = [
    ...candidate.courses.flatMap(({ courseId }) => [
      `courses/${courseId}`,
      `course_catalog_content/${courseId}`,
    ]),
    ...candidate.instructors.map(({ instructorId }) => `instructors/${instructorId}`),
  ];
  // Independent from the builder: the stored scope of every published source is read again.
  const sources = paths.length
    ? await firestore.getAll(...paths.map((path) => firestore.doc(path)), {
        fieldMask: ['dataScope', 'testSessionId'],
      })
    : [];
  const published = state?.detailsFingerprints ?? {};
  const next = candidate.detailsFingerprints;
  const withdrawn = Boolean(candidate.limit) || state?.enabled === false;
  return {
    enabled: state?.enabled ?? true,
    publishedRevision: (home.get('revision') as number | undefined) ?? null,
    sourceDocuments: candidate.sourceDocuments,
    courses: candidate.courses.length,
    instructors: candidate.instructors.length,
    homeBytes: candidate.homeBytes,
    maxDetailsBytes: candidate.maxDetailsBytes,
    limit: candidate.limit ?? null,
    nearLimit: candidate.nearLimit,
    schemaValid:
      PublicHomeSchema.safeParse({
        ...service,
        courses: candidate.courses,
        instructors: candidate.instructors,
      }).success &&
      [...candidate.details.values()].every(
        (details) => PublicHomeCourseDetailsSchema.safeParse({ ...service, ...details }).success
      ),
    scopeViolations: sources
      .filter(
        (doc) =>
          !doc.exists ||
          ![undefined, 'live'].includes(doc.get('dataScope')) ||
          doc.get('testSessionId') !== undefined
      )
      .map((doc) => doc.ref.path),
    homeChanged: withdrawn
      ? home.exists
      : !home.exists || state?.homeFingerprint !== candidate.homeFingerprint,
    detailsToWrite: withdrawn
      ? 0
      : Object.keys(next).filter((id) => published[id] !== next[id]).length,
    detailsToDelete: Object.keys(published).filter((id) => withdrawn || !next[id]).length,
    excluded: candidate.excluded,
  };
}

export async function runPublicHomeOperator(
  firestore: Firestore,
  mode: PublicHomeOperatorMode
): Promise<unknown> {
  if (mode === 'plan') return planPublicHome(firestore);
  if (mode === 'disable') return setPublicHomeEnabled(firestore, false);
  if (mode === 'enable') await setPublicHomeEnabled(firestore, true);
  const plan = await planPublicHome(firestore);
  if (plan.scopeViolations.length || (!plan.schemaValid && !plan.limit)) {
    throw new Error('Rebuild refused: the plan has scope or schema violations');
  }
  return rebuildPublicHome(firestore, 'operator', { verify: true });
}
