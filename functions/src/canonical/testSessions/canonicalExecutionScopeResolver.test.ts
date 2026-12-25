import { describe, expect, it, vi } from 'vitest';
import { AccountIdSchema } from '@ski-academy/shared-domain';
import {
  CanonicalExecutionScopeError,
  resolveCanonicalExecutionScope,
} from './canonicalExecutionScopeResolver';

const accountId = AccountIdSchema.parse('account_scope_resolver_01');
const retired = { name: 'CanonicalExecutionScopeError', code: 'TEST_SESSIONS_RETIRED' };

function store(actor?: Record<string, unknown>) {
  return { readTestActor: vi.fn(async () => actor) };
}

function input(isAdministrator = false) {
  return { accountId, accountLifecycleStatus: 'active' as const, isAdministrator };
}

describe('resolveCanonicalExecutionScope', () => {
  it.each([
    ['no Account yet (bootstrap)', undefined],
    ['a LIVE Account', { dataScope: 'live' }],
    ['a legacy Account without a scope', { role: 'user' }],
  ])('resolves %s to LIVE', async (_, accountRecord) => {
    for (const isAdministrator of [false, true]) {
      await expect(
        resolveCanonicalExecutionScope(store(), { ...input(isAdministrator), accountRecord })
      ).resolves.toEqual({ dataScope: 'live' });
    }
  });

  it.each(['test_scope_resolver_01', 'bad/session', '', null])(
    'refuses a requested session %j before any read instead of ignoring it',
    async (requestedTestSessionId) => {
      const reads = store();
      await expect(
        resolveCanonicalExecutionScope(reads, {
          ...input(true),
          accountRecord: { dataScope: 'live' },
          requestedTestSessionId,
        })
      ).rejects.toMatchObject(retired);
      expect(reads.readTestActor).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['test', { dataScope: 'test' }],
    ['test with a session', { dataScope: 'test', testSessionId: 'test_scope_resolver_01' }],
    ['live with a session', { dataScope: 'live', testSessionId: 'test_scope_resolver_01' }],
    ['a session only', { testSessionId: 'test_scope_resolver_01' }],
    ['unknown', { dataScope: 'staging' }],
  ])('refuses an Account scoped as %s without a registry record', async (_, accountRecord) => {
    await expect(
      resolveCanonicalExecutionScope(store(), { ...input(), accountRecord })
    ).rejects.toMatchObject(retired);
  });

  it.each([{ allowed: true }, { allowed: false }, {}])(
    'refuses any registered TestActor, even with a LIVE Account (%j)',
    async (actor) => {
      await expect(
        resolveCanonicalExecutionScope(store(actor), {
          ...input(true),
          accountRecord: { dataScope: 'live' },
        })
      ).rejects.toBeInstanceOf(CanonicalExecutionScopeError);
    }
  );
});
