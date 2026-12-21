import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { assertOperatorTarget, operatorWriteConfirmation } from '../publicHome/publicHomeOperator';
import {
  PublicPhoneDecisionsSchema,
  applyPublicInstructorPhones,
  checkPublicInstructorPhones,
  planPublicInstructorPhones,
} from './publicInstructorPhoneMigration';

const USAGE =
  'Usage: publicInstructorPhoneCli --project <id> [--decisions <file.json>] [--apply]\n' +
  'Without --apply it only reads. --apply needs a decisions file.';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let projectId: string | undefined;
  let file: string | undefined;
  let apply = false;
  while (args.length) {
    const flag = args.shift();
    if (flag === '--project' && !projectId) projectId = args.shift();
    else if (flag === '--decisions' && !file) file = args.shift();
    else if (flag === '--apply' && !apply) apply = true;
    else throw new Error(USAGE);
  }
  if (!projectId || (apply && !file)) throw new Error(USAGE);
  assertOperatorTarget(projectId, process.env);
  const decisions = file
    ? PublicPhoneDecisionsSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
    : undefined;
  const confirmation = apply
    ? operatorWriteConfirmation(
        'publish-phones',
        projectId,
        process.env,
        Boolean(process.stdin.isTTY && process.stdout.isTTY)
      )
    : undefined;
  const firestore = getFirestore(
    initializeApp({
      projectId,
      ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
    })
  );
  if (!decisions) {
    console.log(JSON.stringify(await planPublicInstructorPhones(firestore), null, 2));
    return;
  }
  const checked = await checkPublicInstructorPhones(firestore, decisions);
  console.log(JSON.stringify({ projectId, dryRun: !apply, checked }, null, 2));
  if (!apply) return;
  if (confirmation) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question(`Type "${confirmation}" to continue: `);
    prompt.close();
    if (answer.trim() !== confirmation) throw new Error('Not confirmed. Nothing was changed.');
  }
  console.log(JSON.stringify(await applyPublicInstructorPhones(firestore, decisions), null, 2));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
