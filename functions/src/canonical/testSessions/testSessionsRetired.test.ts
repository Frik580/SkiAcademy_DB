import type { CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logSecurityCommandEvent } from '../commands/securityCommandLogging';
import { createQueryKaspiPaymentsHandler } from '../readModels/queryKaspiPaymentsCallable';
import { createQueryLessonPricingSettingsReadModelHandler } from '../readModels/queryLessonPricingSettingsReadModelCallable';
import { createRetiredTestSessionHandler, refuseRequestedTestSession } from './testSessionsRetired';

vi.mock('../../deploymentProvenanceBootstrap', () => ({}));
vi.mock('../commands/securityCommandLogging', async (original) => ({
  ...(await original<typeof import('../commands/securityCommandLogging')>()),
  logSecurityCommandEvent: vi.fn(),
}));
// Any Firestore access would mean the refusal came too late.
vi.mock('../../adminFirestore', () => ({
  getAdminFirestore: () => {
    throw new Error('Unexpected Firestore access');
  },
}));
import * as functions from '../../index';

type Callable = {
  run(request: unknown): Promise<unknown>;
  __endpoint?: { callableTrigger?: unknown };
};
const callables = Object.entries(functions as unknown as Record<string, Callable>).filter(
  ([, value]) => value.__endpoint?.callableTrigger !== undefined
);
const retired = { code: 'permission-denied', details: { code: 'TEST_SESSIONS_RETIRED' } };
const auth = { uid: 'account_old_tab', token: {} };

describe('retired Test Sessions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('covers every exported callable', () => {
    expect(callables.length).toBeGreaterThan(35);
  });

  it.each(callables.map(([name]) => name))(
    'refuses a requested session in %s before Firestore access',
    async (name) => {
      const callable = (functions as unknown as Record<string, Callable>)[name];
      for (const caller of [auth, undefined]) {
        await expect(
          callable.run({ auth: caller, data: { requestedTestSessionId: 'test_old_tab' } })
        ).rejects.toMatchObject(retired);
      }
    }
  );

  it.each([undefined, null, 'text', {}, { requestedTestSessionId: undefined }])(
    'lets an ordinary payload %j through',
    (data) => {
      expect(() => refuseRequestedTestSession('endpoint', { data })).not.toThrow();
      expect(logSecurityCommandEvent).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      'lesson pricing',
      createQueryLessonPricingSettingsReadModelHandler,
      { scope: 'lesson_pricing_settings' },
    ],
    ['own Kaspi payments', createQueryKaspiPaymentsHandler, { scope: 'mine' }],
  ] as const)('refuses a TEST Account in the %s read', async (_, createHandler, data) => {
    const at = { seconds: 1_700_000_000, nanoseconds: 0 };
    const account = {
      accountId: auth.uid,
      lifecycle: { status: 'active' },
      revision: 1,
      createdAt: at,
      updatedAt: at,
      audit: {
        createdByCommandId: 'command_seed_account',
        lastChangedByCommandId: 'command_seed_account',
        correlationId: 'correlation_seed_account',
      },
      dataScope: 'test',
    };
    const doc = vi.fn(() => ({ get: async () => ({ exists: true, data: () => account }) }));
    const handler = createHandler({ doc } as unknown as Firestore) as (
      request: unknown
    ) => Promise<unknown>;
    await expect(handler({ auth, data })).rejects.toMatchObject(retired);
    expect(doc).toHaveBeenCalledExactlyOnceWith(`users/${auth.uid}`);
  });

  it('refuses both Test Session Functions for signed-in callers and requires sign-in', async () => {
    const handler = createRetiredTestSessionHandler('executeTestSessionLifecycle');
    await expect(handler({ auth } as unknown as CallableRequest<unknown>)).rejects.toMatchObject(
      retired
    );
    expect(logSecurityCommandEvent).toHaveBeenCalledExactlyOnceWith({
      actor: { kind: 'account', id: auth.uid },
      commandKind: 'executeTestSessionLifecycle',
      resultCode: 'TEST_SESSIONS_RETIRED',
      scope: 'TEST',
    });
    await expect(handler({})).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
