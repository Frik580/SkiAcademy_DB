import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./deploymentProvenanceBootstrap', () => ({}));
vi.mock('./adminFirestore', () => ({ getAdminFirestore: () => ({}) }));
const admitRequest = vi.hoisted(() => vi.fn());
vi.mock('./security/requestAdmission', async (original) => ({
  ...(await original<typeof import('./security/requestAdmission')>()),
  admitRequest,
}));

const source = readFileSync(resolve(__dirname, 'index.ts'), 'utf8');
/** Triggers and schedulers with the module each of them loads. */
const background = [
  ...source.matchAll(
    /const (\w+) = backgroundModule\(\s*\[([^\]]*)\],\s*\(\) => import\('([^']+)'\)\s*\)/g
  ),
].map(([, loader, names, path]) => ({
  loader,
  path,
  functions: [...names.matchAll(/'(\w+)'/g)].map(([, name]) => name),
}));
const request = (data: unknown) =>
  ({
    auth: { uid: 'account', token: {} },
    data,
    rawRequest: { headers: { 'x-forwarded-for': '203.0.113.9' } },
  }) as never;

describe('lazily loaded handlers', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('GUEST_ACTION_TOKEN_SECRET', 'secret');
    admitRequest.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('./chat/chatMessagesRead');
  });

  it('keeps the code of handlers out of the entry point', () => {
    const imported = [...source.matchAll(/^(?:import|export)[^;]*? from '(\.[^']+)'/gm)].map(
      ([, path]) => path
    );
    // Everything here is loaded by the container of every Function.
    expect(imported.sort()).toEqual([
      './adminFirestore',
      './canonical/commands/guestReservationActorKey',
      './canonical/publicHome/publicHomePublisher', // a type
      './canonical/scope/retiredTestSessions',
      './chat/chatMessagesRequestCost',
      './observability/callableTrace',
      './observability/moduleStartup',
      './security/callablePreflight',
      './security/clientCollections',
      './security/requestAdmission',
      './stagingHttpCanaryRuntime',
    ]);
    expect(source).toContain("import type { PublicHomeEventSource } from './canonical/publicHome");
  });

  it('names an existing export in every lazy import', async () => {
    const used = [
      // onCall: () => import('path'), ({ name }, request) =>
      ...[...source.matchAll(/import\('([^']+)'\),\s*(?:async )?\(\{([^}]*)\}, request\)/g)].map(
        ([, path, names]) => [path, names] as const
      ),
      // const load = backgroundModule([...], () => import('path')); const { name } = await load()
      ...background.map(({ path, loader }) => {
        const names = [...source.matchAll(/const \{([^}]*)\} =\s*await (\w+)\(\)/g)]
          .filter(([, , called]) => called === loader)
          .map(([, name]) => name);
        expect(names, loader).not.toHaveLength(0);
        return [path, names.join()] as const;
      }),
      // (await import('path')).name
      ...[...source.matchAll(/\(await import\('([^']+)'\)\)\s*\.(\w+)/g)].map(
        ([, path, names]) => [path, names] as const
      ),
    ];
    expect(used).toHaveLength(source.match(/\bimport\(/g)!.length);
    for (const [path, names] of used) {
      const module = await import(resolve(__dirname, `${path}.ts`));
      for (const name of names.split(',').map((value) => value.trim())) {
        if (name) expect(module[name], `${path} ${name}`).toBeTypeOf('function');
      }
    }
  }, 60_000);

  it.each([
    ['queryChatMessages', 1],
    ['mutateChatMessage', 0],
    [undefined, 0],
  ])('loads the handler at startup only in its own container: %s', async (target, loads) => {
    const load = vi.fn(() => ({ createQueryChatMessages: () => async () => 'answer' }));
    vi.doMock('./chat/chatMessagesRead', load);
    if (target) vi.stubEnv('FUNCTION_TARGET', target);
    const { queryChatMessages } = await import('./index');
    if (loads) await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(loads));
    else {
      await new Promise((done) => setTimeout(done, 50));
      expect(load).not.toHaveBeenCalled();
    }
    await expect(queryChatMessages.run(request({}))).resolves.toBe('answer');
    await queryChatMessages.run(request({}));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('loads the module of every trigger and scheduler at startup', async () => {
    const exported = [
      ...source.matchAll(/export const (\w+) = (?:clientSignal|onDocument\w+|onSchedule)\(/g),
    ].map(([, name]) => name);
    expect(exported).toHaveLength(23);
    expect([...new Set(background.flatMap(({ functions }) => functions))].sort()).toEqual(
      exported.sort()
    );
    // The body of each Function waits for the modules that name it, and for no other.
    for (const name of exported) {
      const start = source.indexOf(`export const ${name} =`);
      const body = source.slice(start, source.indexOf('\n);', start));
      const signal = /= clientSignal\(([^;]*?)\);/.exec(source.slice(start));
      if (signal?.index === body.indexOf('= clientSignal(') && signal.index >= 0) {
        // The second argument makes the signal rebuild the public home as well.
        expect(
          background.filter(({ functions }) => functions.includes(name)).map(({ loader }) => loader)
        ).toEqual([
          'loadScopedClientReads',
          ...(signal[1].includes(',') ? ['loadPublicHomeEvents'] : []),
        ]);
        continue;
      }
      expect([...body.matchAll(/await (load\w+)\(\)/g)].map(([, loader]) => loader)).toEqual(
        background.filter(({ functions }) => functions.includes(name)).map(({ loader }) => loader)
      );
    }

    const load = vi.fn(() => ({ purgeExpiredNotifications: vi.fn() }));
    vi.doMock('./purgeExpiredNotifications', load);
    vi.stubEnv('FUNCTION_TARGET', 'scheduledPurgeExpiredNotifications');
    await import('./index');
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    vi.doUnmock('./purgeExpiredNotifications');
  });

  it('checks the request limit first and counts every chat of a homework batch', async () => {
    const load = vi.fn(() => ({ createQueryChatMessages: () => async () => 'answer' }));
    vi.doMock('./chat/chatMessagesRead', load);
    const { queryChatMessages, queryAdminIssueReadModels } = await import('./index');
    const threads = ['a', 'b', 'c'].map((threadId) => ({ threadId, take: 5 }));
    admitRequest.mockRejectedValueOnce(new Error('limited'));
    await expect(queryChatMessages.run(request({ threads }))).rejects.toThrow('limited');
    expect(load).not.toHaveBeenCalled();

    await queryChatMessages.run(request({ threads }));
    expect(admitRequest.mock.lastCall?.[2]).toBe(120);
    expect(admitRequest.mock.lastCall?.[5]).toBe(3);
    await queryAdminIssueReadModels.run(request({})).catch(() => undefined);
    expect(admitRequest.mock.lastCall?.[5]).toBeUndefined();
  });
});
