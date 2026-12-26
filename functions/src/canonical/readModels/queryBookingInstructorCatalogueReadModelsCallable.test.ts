import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import {
  AccountIdSchema,
  AccountSchema,
  CorrelationIdSchema,
  timestampFromDate,
} from '@ski-academy/shared-domain';
import { readRepoFile } from '../../../../tests/helpers/readRepoFile';
import { createQueryBookingInstructorCatalogueReadModelsHandler } from './queryBookingInstructorCatalogueReadModelsCallable';

const liveAccountId = AccountIdSchema.parse('account_catalogue_live_01');
const actorAccountId = AccountIdSchema.parse('account_catalogue_actor_01');
const adminAccountId = AccountIdSchema.parse('account_catalogue_admin_01');
const sessionA = 'test_catalogue_callable_a01';
const sessionB = 'test_catalogue_callable_b01';
const retired = { code: 'permission-denied', details: { code: 'TEST_SESSIONS_RETIRED' } };
const createdAt = timestampFromDate(new Date('2026-01-01T00:00:00.000Z'));
const correlationId = CorrelationIdSchema.parse('correlation_catalogue_callable_01');
const audit = {
  createdByCommandId: 'command_seed',
  lastChangedByCommandId: 'command_seed',
  correlationId,
};

function account(accountId: ReturnType<typeof AccountIdSchema.parse>, dataScope?: 'test') {
  return AccountSchema.parse({
    accountId,
    ...(dataScope ? { dataScope } : {}),
    lifecycle: { status: 'active' as const },
    revision: 1,
    createdAt,
    updatedAt: createdAt,
    audit,
  });
}


function instructor(name: string, fields: Record<string, unknown> = {}) {
  return {
    name,
    specialty: 'ski',
    pricePerHourKZT: 30_000,
    isAvailable: true,
    ...fields,
  };
}

function firestore(): Firestore {
  const seed: Record<string, Record<string, unknown>> = {
    [`users/${liveAccountId}`]: { ...account(liveAccountId), role: 'user' },
    [`users/${actorAccountId}`]: { ...account(actorAccountId, 'test'), role: 'user' },
    [`users/${adminAccountId}`]: { ...account(adminAccountId), role: 'admin' },
    'instructors/instructor_callable_live': instructor('Arsenii', { dataScope: 'live' }),
    'instructors/instructor_callable_legacy': instructor('Elena'),
    'instructors/instructor_callable_test_a': instructor('Test Coach', {
      dataScope: 'test',
      testSessionId: sessionA,
    }),
    'instructors/instructor_callable_test_b': instructor('Other Session Coach', {
      dataScope: 'test',
      testSessionId: sessionB,
    }),
  };

  return {
    collection(name: string) {
      return {
        doc(id: string) {
          const data = seed[`${name}/${id}`];
          return {
            get: async () => ({
              exists: data !== undefined,
              data: () => data,
            }),
          };
        },
        limit() {
          return {
            get: async () => ({
              docs: Object.entries(seed)
                .filter(([path]) => path.startsWith(`${name}/`) && path.split('/').length === 2)
                .map(([path, data]) => ({
                  id: path.split('/')[1]!,
                  data: () => data,
                })),
            }),
          };
        },
      };
    },
  } as unknown as Firestore;
}

function request(uid: string | undefined, data: Record<string, unknown> = {}) {
  return {
    ...(uid ? { auth: { uid } } : {}),
    data,
  } as CallableRequest<Record<string, unknown>>;
}

describe('queryBookingInstructorCatalogueReadModels callable', () => {
  const handler = createQueryBookingInstructorCatalogueReadModelsHandler(firestore());

  it('exports the callable from the functions entrypoint', () => {
    expect(readRepoFile('functions/src/index.ts')).toContain(
      'export const queryBookingInstructorCatalogueReadModels'
    );
  });

  it('rejects a guest', async () => {
    await expect(handler(request(undefined))).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('rejects a guest even when the request key is present', async () => {
    await expect(
      handler(
        request(undefined, {
          idempotencyKey: 'read:booking_instructor_catalogue:rs:live',
        })
      )
    ).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('returns LIVE instructors for an ordinary account and hides TEST', async () => {
    const result = await handler(request(liveAccountId));
    expect(result.items.map((item) => item.name)).toEqual(['Arsenii', 'Elena']);
  });

  it('refuses a TestActor and never answers with either scope', async () => {
    await expect(handler(request(actorAccountId, {}))).rejects.toMatchObject(retired);
  });

  it('returns LIVE instructors when a LIVE account sends the same request key', async () => {
    const result = await handler(
      request(liveAccountId, {
        idempotencyKey: 'read:booking_instructor_catalogue:rs:live',
      })
    );
    expect(result.items.map((item) => item.name)).toEqual(['Arsenii', 'Elena']);
  });

  it('keeps an explicit LIVE administrator on LIVE instructors', async () => {
    const result = await handler(request(adminAccountId));
    expect(result.items.map((item) => item.name)).toEqual(['Arsenii', 'Elena']);
  });

  it('refuses a requested TestSession for an administrator and a TestActor', async () => {
    for (const uid of [adminAccountId, actorAccountId]) {
      await expect(
        handler(request(uid, { requestedTestSessionId: sessionA }))
      ).rejects.toMatchObject(retired);
    }
  });
});
