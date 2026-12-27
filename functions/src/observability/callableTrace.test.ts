import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { info } from 'firebase-functions/logger';
import { HttpsError } from 'firebase-functions/v2/https';
import { admitRequest } from '../security/requestAdmission';
import { readRepoFile } from '../../../tests/helpers/readRepoFile';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const lines = () => vi.mocked(info).mock.calls.map((call) => call[1] as Record<string, unknown>);

/** Instance counters live in the module, so every test starts as a new instance. */
async function freshTrace() {
  vi.resetModules();
  const { markModulesLoaded } = await import('./moduleStartup');
  return { markModulesLoaded, ...(await import('./callableTrace')) };
}

describe('callable request trace', () => {
  beforeEach(() => {
    vi.mocked(info).mockReset();
  });

  it('writes one line whose stages add up to the total', async () => {
    const { traceCallable } = await freshTrace();
    const result = await traceCallable('endpoint', {}, async (trace) => {
      await trace.admission(async (onAttempt) => {
        onAttempt();
        await sleep(40);
      });
      await trace.admission(async (onAttempt) => {
        onAttempt();
        onAttempt();
        await sleep(40);
      });
      return trace.handler(async () => {
        await sleep(80);
        return { scope: 'account_hot', items: ['private'] };
      });
    });

    expect(result).toEqual({ scope: 'account_hot', items: ['private'] });
    expect(lines()).toHaveLength(1);
    const line = lines()[0] as Record<string, number>;
    expect(line).toMatchObject({
      endpoint: 'endpoint',
      outcome: 'ok',
      scope: 'account_hot',
      admissionAttempts: 3,
    });
    expect(line.admissionMs).toBeGreaterThanOrEqual(70);
    expect(line.handlerMs).toBeGreaterThanOrEqual(70);
    expect(line.totalMs - line.admissionMs - line.handlerMs).toBeLessThanOrEqual(
      line.totalMs * 0.1
    );
  });

  it('marks one first request, reports concurrency and gives startup time to every line', async () => {
    const { markModulesLoaded, traceCallable } = await freshTrace();
    markModulesLoaded();
    await Promise.all([
      traceCallable('endpoint', {}, () => sleep(20)),
      traceCallable('endpoint', {}, () => sleep(30)),
    ]);
    await traceCallable('endpoint', {}, () => sleep(0));

    expect(lines().map((line) => line.firstOnInstance)).toEqual([true, false, false]);
    expect(lines().map((line) => line.concurrentRequests)).toEqual([1, 2, 1]);
    // Requests that waited for the same cold start are recognised by age minus startup.
    for (const line of lines() as Record<string, number>[]) {
      expect(line.instanceAgeMs).toBeGreaterThanOrEqual(line.startupMs);
    }
  });

  it('logs request values only when they are known constants', async () => {
    const { traceCallable } = await freshTrace();
    const secret = 'person@example.test';
    await traceCallable(
      'executeCanonicalCommand',
      { kind: 'provision_self_participant', intent: { note: secret }, scope: secret },
      async () => ({})
    );
    await traceCallable(
      'queryScopedClientDocuments',
      { collection: 'instructors', cursor: secret },
      async () => ({})
    );
    await traceCallable('endpoint', { kind: secret, collection: secret }, async () => ({}));
    await traceCallable('endpoint', null, async () => undefined);

    const [command, documents, unknown] = lines();
    expect(command).toMatchObject({ commandKind: 'provision_self_participant' });
    expect(documents).toMatchObject({ collection: 'instructors' });
    expect(unknown).not.toHaveProperty('commandKind');
    expect(unknown).not.toHaveProperty('collection');
    expect(JSON.stringify(lines())).not.toContain(secret);
  });

  it('drops a result scope that is not a plain name', async () => {
    const { traceCallable } = await freshTrace();
    for (const scope of ['account_8f3ca', 'person@example.test', 'Xy', 'a'.repeat(41), '', {}]) {
      await traceCallable('endpoint', {}, async () => ({ scope }));
    }
    expect(lines()).toHaveLength(6);
    for (const line of lines()) expect(line).not.toHaveProperty('scope');
  });

  it('keeps the startup marker free of imports, because it is part of every fingerprint', () => {
    expect(readRepoFile('functions/src/observability/moduleStartup.ts')).not.toMatch(
      /\bimport\b[^\n]*from|require\(/
    );
  });

  it('rethrows the original error and logs its code without the message', async () => {
    const { traceCallable } = await freshTrace();
    const denied = new HttpsError('permission-denied', 'private reason', { code: 'private' });
    await expect(
      traceCallable('endpoint', {}, (trace) => trace.admission(() => Promise.reject(denied)))
    ).rejects.toBe(denied);
    const crash = new Error('private path');
    await expect(
      traceCallable('endpoint', {}, (trace) => trace.handler(() => Promise.reject(crash)))
    ).rejects.toBe(crash);

    expect(lines().map((line) => line.outcome)).toEqual(['permission-denied', 'internal']);
    expect(lines()[0]).not.toHaveProperty('handlerMs');
    expect(JSON.stringify(lines())).not.toContain('private');
  });

  it('keeps the result when logging fails', async () => {
    const { traceCallable } = await freshTrace();
    vi.mocked(info).mockImplementation(() => {
      throw new Error('logging unavailable');
    });
    await expect(traceCallable('endpoint', {}, async () => 'done')).resolves.toBe('done');
  });

  it('counts every attempt of the admission transaction', async () => {
    const set = vi.fn();
    const tx = { get: async () => ({ data: () => undefined }), set };
    const db = {
      doc: () => ({}),
      // A conflicting transaction runs its callback again.
      runTransaction: async (callback: (value: typeof tx) => Promise<boolean>) => {
        await callback(tx);
        return callback(tx);
      },
    } as unknown as Firestore;
    const onAttempt = vi.fn();
    await admitRequest(db, 'key', 120, undefined, onAttempt);
    expect(onAttempt).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenLastCalledWith({}, expect.objectContaining({ count: 1 }));
  });
});
