import { createInterface } from 'node:readline/promises';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { parsePublicHomeOperatorCommand, runPublicHomeOperator } from './publicHomeOperator';

async function main(): Promise<void> {
  const { mode, projectId, confirmation } = parsePublicHomeOperatorCommand(
    process.argv.slice(2),
    process.env,
    Boolean(process.stdin.isTTY && process.stdout.isTTY)
  );
  if (confirmation) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question(`Type "${confirmation}" to continue: `);
    prompt.close();
    if (answer.trim() !== confirmation) throw new Error('Not confirmed. Nothing was changed.');
  }
  const app = initializeApp({
    projectId,
    ...(process.env.FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
  });
  const result = await runPublicHomeOperator(getFirestore(app), mode);
  console.log(JSON.stringify({ projectId, mode, result }, null, 2));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
