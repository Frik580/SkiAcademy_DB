import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { chatMessagesRequestCost } from '../chat/chatMessagesRequestCost';
import { admitRequest } from './requestAdmission';

type Counter = { count: unknown; resetAt: number; deleteAt?: Date };

/** Firestore double: transactions of one test run one at a time and commit on success. */
function fakeFirestore(beforeCommit: (transaction: number) => unknown = () => undefined) {
  const store = new Map<string, Counter>();
  const writes: Counter[] = [];
  let transactions = 0;
  const db = {
    doc: (path: string) => path,
    runTransaction: async <T>(callback: (tx: unknown) => Promise<T>): Promise<T> => {
      const transaction = (transactions += 1);
      let pending: [string, Counter] | undefined;
      const result = await callback({
        get: async (path: string) => ({ data: () => store.get(path) }),
        set: (path: string, value: Counter) => (pending = [path, value]),
      });
      await beforeCommit(transaction);
      if (pending) {
        store.set(...pending);
        writes.push(pending[1]);
      }
      return result;
    },
  } as unknown as Firestore;
  return {
    db,
    writes,
    stored: (key: string) => store.get(`security_request_limits/${key}`),
    seed: (key: string, value: Counter) => store.set(`security_request_limits/${key}`, value),
    transactions: () => transactions,
  };
}

const outcomes = async (requests: Promise<void>[]) =>
  (await Promise.allSettled(requests)).map((result) => result.status === 'fulfilled');

describe('admitRequest', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shares one transaction between requests that wait for the same counter', async () => {
    const { db, stored, transactions } = fakeFirestore();
    const admitted = await outcomes(
      Array.from({ length: 6 }, () => admitRequest(db, 'key', 120, 1000))
    );
    expect(admitted).toEqual(Array(6).fill(true));
    expect(transactions()).toBe(2);
    expect(stored('key')).toEqual({
      count: 6,
      resetAt: 61_000,
      deleteAt: new Date(61_000 + 86_400_000),
    });
  });

  it('admits exactly the limit and refuses the rest with the same error', async () => {
    const { db, stored, writes } = fakeFirestore();
    const requests = Array.from({ length: 150 }, () => admitRequest(db, 'key', 120, 1000));
    const admitted = await outcomes(requests);
    expect(admitted.slice(0, 120)).toEqual(Array(120).fill(true));
    expect(admitted.slice(120)).toEqual(Array(30).fill(false));
    await expect(requests[149]).rejects.toMatchObject({
      code: 'resource-exhausted',
      details: { retryAfterSeconds: 60 },
    });
    expect(stored('key')).toMatchObject({ count: 120 });

    const before = writes.length;
    expect(await outcomes([admitRequest(db, 'key', 120, 2000)])).toEqual([false]);
    expect(writes).toHaveLength(before);
    expect(await outcomes([admitRequest(db, 'key', 120, 61_000)])).toEqual([true]);
    expect(stored('key')).toMatchObject({ count: 1, resetAt: 121_000 });
  });

  it('gives the same result as separate consecutive requests', async () => {
    let seed = 7;
    const random = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
    for (let round = 0; round < 200; round += 1) {
      let now = 1000;
      const calls = Array.from({ length: 1 + random(12) }, () => ({
        limit: 1 + random(5),
        now: (now += random(3) === 0 ? random(70_000) : random(50)),
      }));
      const together = fakeFirestore();
      const oneByOne = fakeFirestore();
      if (random(2)) {
        const counter = { count: random(4), resetAt: 1000 + random(60_000) };
        together.seed('key', counter);
        oneByOne.seed('key', counter);
      }
      const expected: boolean[] = [];
      for (const call of calls)
        expected.push(
          ...(await outcomes([admitRequest(oneByOne.db, 'key', call.limit, call.now)]))
        );
      expect(
        await outcomes(calls.map((call) => admitRequest(together.db, 'key', call.limit, call.now)))
      ).toEqual(expected);
      expect(together.stored('key')).toEqual(oneByOne.stored('key'));
    }
  });

  it('counts a request for several chats as that many and refuses it whole', async () => {
    const { db, stored } = fakeFirestore();
    const admit = (cost?: number) => admitRequest(db, 'key', 120, 1000, undefined, cost);
    expect(await outcomes([admit(20), admit(), admit(98), admit(2), admit(1)])).toEqual([
      true,
      true,
      true,
      false,
      true,
    ]);
    expect(stored('key')).toMatchObject({ count: 120 });
  });

  it.each([
    [undefined, 1],
    [{ threadId: 'a' }, 1],
    [{ threads: 'a' }, 1],
    [{ threads: [] }, 1],
    [{ threads: Array(12).fill({}) }, 12],
    // Refused by validation; the counter must not be driven by an arbitrary length.
    [{ threads: Array(5000).fill({}) }, 20],
  ])('prices the chat query %#', (data, cost) => {
    expect(chatMessagesRequestCost(data)).toBe(cost);
  });

  it('counts a request that arrives during a transaction in the next one', async () => {
    let commit = () => {};
    const gate = new Promise<void>((resolve) => (commit = resolve));
    const { db, stored, transactions } = fakeFirestore((n) => (n === 1 ? gate : undefined));
    const first = admitRequest(db, 'key', 1, 1000);
    await new Promise((resolve) => setImmediate(resolve));
    const late = admitRequest(db, 'key', 1, 1000);
    commit();
    expect(await outcomes([first, late])).toEqual([true, false]);
    expect(transactions()).toBe(2);
    expect(stored('key')).toMatchObject({ count: 1 });
  });

  it('admits nobody when the shared transaction fails and recovers afterwards', async () => {
    const { db, stored } = fakeFirestore((n) => {
      if (n === 2) throw new Error('unavailable');
    });
    const requests = Array.from({ length: 4 }, () => admitRequest(db, 'key', 120, 1000));
    expect(await outcomes(requests)).toEqual([true, false, false, false]);
    await expect(requests[3]).rejects.toThrow('unavailable');
    expect(stored('key')).toMatchObject({ count: 1 });
    expect(await outcomes([admitRequest(db, 'key', 120, 1000)])).toEqual([true]);
    expect(stored('key')).toMatchObject({ count: 2 });
  });

  it('still serves the requests that wait behind a failed transaction', async () => {
    const { db, stored } = fakeFirestore((n) => {
      if (n === 1) throw new Error('unavailable');
    });
    const requests = Array.from({ length: 3 }, () => admitRequest(db, 'key', 120, 1000));
    expect(await outcomes(requests)).toEqual([false, true, true]);
    expect(stored('key')).toMatchObject({ count: 2 });
  });

  it('does not hold the waiting requests behind a transaction that hangs', async () => {
    vi.useFakeTimers();
    let finish = () => {};
    const hanging = new Promise<void>((resolve) => (finish = resolve));
    const { db, transactions } = fakeFirestore((n) => (n === 1 ? hanging : undefined));
    const [first, ...waiting] = Array.from({ length: 6 }, () => admitRequest(db, 'key', 120, 1000));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(transactions()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcomes(waiting)).toEqual(Array(5).fill(true));
    expect(transactions()).toBe(2);

    // Neither the hanging transaction nor its late end disturbs later requests.
    expect(await outcomes([admitRequest(db, 'key', 120, 1000)])).toEqual([true]);
    finish();
    expect(await outcomes([first])).toEqual([true]);
    const later = Array.from({ length: 3 }, () => admitRequest(db, 'key', 120, 1000));
    expect(await outcomes(later)).toEqual([true, true, true]);
    expect(transactions()).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps sharing transactions after a hanging one ends late', async () => {
    vi.useFakeTimers();
    let finishFirst = () => {};
    let finishSecond = () => {};
    const first = new Promise<void>((resolve) => (finishFirst = resolve));
    const second = new Promise<void>((resolve) => (finishSecond = resolve));
    const { db, transactions } = fakeFirestore((n) => [first, second][n - 1]);
    const requests = [admitRequest(db, 'key', 120, 1000)];
    await vi.advanceTimersByTimeAsync(10_000);
    requests.push(admitRequest(db, 'key', 120, 1000));
    finishFirst();
    await vi.advanceTimersByTimeAsync(0);
    requests.push(...Array.from({ length: 3 }, () => admitRequest(db, 'key', 120, 1000)));
    await vi.advanceTimersByTimeAsync(0);
    expect(transactions()).toBe(2);
    finishSecond();
    expect(await outcomes(requests)).toEqual(Array(5).fill(true));
    expect(transactions()).toBe(3);
  });

  it('decides by the last attempt when another instance fills the counter meanwhile', async () => {
    const counts = [119, 120];
    const db = {
      doc: () => ({}),
      runTransaction: async (callback: (value: unknown) => Promise<unknown>) => {
        const attempt = () => {
          const count = counts.shift();
          return callback({
            get: async () => ({ data: () => ({ count, resetAt: 61_000 }) }),
            set: () => undefined,
          });
        };
        await attempt();
        return attempt();
      },
    } as unknown as Firestore;
    expect(await outcomes([admitRequest(db, 'key', 120, 1000)])).toEqual([false]);
  });

  it('counts a retried transaction once and reports every attempt to every request', async () => {
    const set = vi.fn();
    const tx = {
      get: async () => ({ data: () => ({ count: 5, resetAt: 61_000 }) }),
      set,
    };
    const db = {
      doc: () => ({}),
      runTransaction: async (callback: (value: typeof tx) => Promise<unknown>) => {
        await callback(tx);
        return callback(tx);
      },
    } as unknown as Firestore;
    const attempts = [vi.fn(), vi.fn(), vi.fn()];
    await Promise.all(attempts.map((onAttempt) => admitRequest(db, 'key', 120, 1000, onAttempt)));
    attempts.forEach((onAttempt) => expect(onAttempt).toHaveBeenCalledTimes(2));
    expect(set.mock.calls.map(([, value]) => value.count)).toEqual([6, 6, 7, 7]);
  });

  it('never makes one counter wait for another', async () => {
    const never = new Promise<void>(() => {});
    const { db } = fakeFirestore((n) => (n === 1 ? never : undefined));
    void admitRequest(db, 'slow', 120, 1000);
    expect(await outcomes([admitRequest(db, 'other', 120, 1000)])).toEqual([true]);
  });

  it('refuses while the stored count is not a number', async () => {
    const { db, seed, writes } = fakeFirestore();
    seed('key', { count: 'broken', resetAt: 61_000 });
    expect(
      await outcomes([admitRequest(db, 'key', 120, 1000), admitRequest(db, 'key', 120, 1000)])
    ).toEqual([false, false]);
    expect(writes).toHaveLength(0);
  });
});
