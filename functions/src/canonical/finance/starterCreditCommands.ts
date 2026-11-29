import {
  CanonicalCommandError,
  commandSuccessResult,
  LIVE_CANONICAL_EXECUTION_SCOPE,
  resolveCommandIdempotencyIdentity,
  type CommandEnvelope,
  type CommandExecutionEnvironment,
  type CommandResult,
} from '@ski-academy/shared-domain';
import type { CommandHandlerMap } from '../commands/canonicalCommands';
import { readCanonicalCommandReplay } from '../commands/idempotentCommandExecution';
import type { CanonicalTransactionExecutor } from '../transactions';
import { scopeCanonicalTransactionSession } from '../transactions/scopedCanonicalTransaction';
import { assertStarterCreditGrantAuthorization } from './financeAuthorization';
import { parseTestActor, testActorPath } from '../testSessions/testSessionStore';
import { crossScopeCommandError } from '../testSessions/assertTestMutableResourceScope';
import { accountPath, parseAccount } from './financeStore';

export function grantStarterCreditHandler(
  envelope: CommandEnvelope<'grant_starter_credit'>,
  environment: CommandExecutionEnvironment,
  executor: CanonicalTransactionExecutor
): Promise<CommandResult<'grant_starter_credit'>> {
  assertStarterCreditGrantAuthorization(envelope);
  const { actor, correlationId } = envelope.context;
  const disabledResult = commandSuccessResult(envelope.kind, correlationId);
  const scope = environment.scope ?? LIVE_CANONICAL_EXECUTION_SCOPE;
  if (scope.dataScope === 'test') return Promise.resolve(disabledResult);
  if (actor.kind !== 'account') throw new CanonicalCommandError('forbidden', { correlationId });

  // Old clients still await this command during login. Preserve historical replay
  // and access checks while keeping every new request entirely read-only.
  const identity = resolveCommandIdempotencyIdentity(envelope, scope);
  return executor.runAtomic({
    correlationId,
    run: async (baseSession) => {
      const session = scopeCanonicalTransactionSession(baseSession, scope);
      const replay = await readCanonicalCommandReplay(session, envelope, identity);
      if (replay) return replay;

      const accountDocumentPath = accountPath(actor.accountId);
      const accountRead = await session.tx.get({ path: accountDocumentPath });
      session.plan.planRead({ path: accountDocumentPath, category: 'authorization_check' });
      const account = parseAccount(accountRead.data);
      if (!account || account.lifecycle.status !== 'active') {
        throw new CanonicalCommandError('validation', {
          correlationId,
          details: { resourceKind: 'participant', reason: 'conflict' },
        });
      }

      const actorPath = testActorPath(actor.accountId);
      const testActorRead = await session.tx.get({ path: actorPath });
      session.plan.planRead({ path: actorPath, category: 'authorization_check' });
      if (parseTestActor(testActorRead.data)?.allowed) {
        throw crossScopeCommandError(correlationId, 'unsupported');
      }

      return disabledResult;
    },
  });
}

export function createStarterCreditCommandHandlers(
  executor: CanonicalTransactionExecutor
): Partial<CommandHandlerMap> {
  return {
    grant_starter_credit: (envelope, environment) =>
      grantStarterCreditHandler(envelope, environment, executor),
  };
}
