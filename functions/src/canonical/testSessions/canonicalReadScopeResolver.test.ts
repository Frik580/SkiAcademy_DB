import { describe, expect, it, vi } from 'vitest';
import {
  AccountIdSchema,
  LIVE_CANONICAL_READ_SCOPE,
  timestampFromDate,
} from '@ski-academy/shared-domain';
import { resolveCanonicalReadScope } from './canonicalReadScopeResolver';

const at = timestampFromDate(new Date('2026-09-21T00:00:00.000Z'));
const accountId = AccountIdSchema.parse('account_read_scope_01');
const retired = { code: 'TEST_SESSIONS_RETIRED' };

function account(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    accountId,
    role: 'user',
    lifecycle: { status: 'active' },
    revision: 1,
    createdAt: at,
    updatedAt: at,
    audit: {
      createdByCommandId: 'command_read_scope_01',
      lastChangedByCommandId: 'command_read_scope_01',
      correlationId: 'correlation_read_scope_01',
    },
    ...extra,
  };
}

function store(record: Record<string, unknown>, actor?: Record<string, unknown>) {
  return { readAccount: vi.fn(async () => record), readTestActor: vi.fn(async () => actor) };
}

describe('resolveCanonicalReadScope', () => {
  it.each([account(), account({ dataScope: 'live' }), account({ role: 'admin' })])(
    'resolves an ordinary Account to LIVE',
    async (record) => {
      await expect(
        resolveCanonicalReadScope(store(record), {
          accountId,
          isAdministrator: record.role === 'admin',
        })
      ).resolves.toEqual(LIVE_CANONICAL_READ_SCOPE);
    }
  );

  it('resolves guest/public callers to LIVE without reads', async () => {
    const reads = store(account());
    await expect(resolveCanonicalReadScope(reads, { isAdministrator: false })).resolves.toEqual(
      LIVE_CANONICAL_READ_SCOPE
    );
    expect(reads.readAccount).not.toHaveBeenCalled();
    expect(reads.readTestActor).not.toHaveBeenCalled();
  });

  it.each([undefined, accountId])(
    'refuses a requested session for caller %s before any read',
    async (caller) => {
      const reads = store(account({ role: 'admin' }));
      await expect(
        resolveCanonicalReadScope(reads, {
          accountId: caller,
          isAdministrator: true,
          requestedTestSessionId: 'test_read_scope_01',
        })
      ).rejects.toMatchObject(retired);
      expect(reads.readAccount).not.toHaveBeenCalled();
    }
  );

  it('refuses a TEST Account with and without its registry record', async () => {
    const record = account({ dataScope: 'test' });
    for (const reads of [store(record), store(record, { allowed: true })]) {
      await expect(
        resolveCanonicalReadScope(reads, { accountId, isAdministrator: false })
      ).rejects.toMatchObject(retired);
    }
  });

  it('refuses a registered TestActor whose Account claims LIVE', async () => {
    await expect(
      resolveCanonicalReadScope(store(account({ dataScope: 'live' }), {}), {
        accountId,
        isAdministrator: false,
      })
    ).rejects.toMatchObject(retired);
  });

  it('still validates the actual Account, not the caller-supplied hint', async () => {
    await expect(
      resolveCanonicalReadScope(
        store(account({ lifecycle: { status: 'disabled', disabledAt: at } })),
        {
          accountId,
          accountLifecycleStatus: 'active',
          isAdministrator: false,
        }
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
