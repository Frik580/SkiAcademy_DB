// @vitest-environment node
// CA-OPS-01: retry budget, error classification, log quota and observation window.
import { describe, expect, it, vi } from 'vitest';
import { productionWriter } from '../../scripts/release/productionSnapshot.mjs';
import { observe, verifyAgainstApproval } from '../../scripts/release/releaseObservation.mjs';
import {
  classifyReadError,
  createRetryBudget,
  redact,
  retryAfterMs,
} from '../../scripts/release/releaseRetry.mjs';

const quiet = () => undefined;
const http = (apiStatus: number, extra = {}) =>
  Object.assign(new Error('HTTP'), { apiStatus, ...extra });

describe('retry budget', () => {
  it('backs off exponentially with jitter and never before Retry-After', async () => {
    const delays: number[] = [];
    const failures = [http(429), http(500), http(503), http(429, { retryAfterMs: 30000 })];
    const budget = createRetryBudget({
      sleep: async (ms: number) => void delays.push(ms),
      random: () => 0.5,
      log: quiet,
    });
    const value = await budget.run('x', async () => {
      const failure = failures.shift();
      if (failure) throw failure;
      return 'ok';
    });
    expect(value).toBe('ok');
    expect(delays).toEqual([1500, 3000, 6000, 30500]);
  });

  it('shares one budget between requests and respects the total wait', async () => {
    const budget = createRetryBudget({
      retries: 3,
      sleep: async () => undefined,
      random: () => 0,
      log: quiet,
    });
    let once = true;
    await budget.run('a', async () => {
      if (once) {
        once = false;
        throw http(503);
      }
    });
    const read = vi.fn(async () => {
      throw http(503);
    });
    await expect(budget.run('b', read)).rejects.toThrow(/retry budget exhausted: 3 retries/);
    expect(read).toHaveBeenCalledTimes(3);
    const strict = createRetryBudget({ waitMs: 60000, sleep: async () => undefined, log: quiet });
    await expect(
      strict.run('c', async () => {
        throw http(429, { retryAfterMs: 3600000 });
      })
    ).rejects.toThrow(/budget exhausted/);
    expect(strict.stats.retries).toBe(0);
  });

  it('separates temporary failures from refusals', () => {
    const transient = (e: any) => classifyReadError(e).transient;
    expect([429, 500, 502, 503].map((s) => transient(http(s)))).toEqual([true, true, true, true]);
    expect([400, 401, 403, 404].some((s) => transient(http(s)))).toBe(false);
    // 403 hidden behind the generic text and the default status 500 of firebase-tools.
    const masked = Object.assign(new Error('An Internal error has occurred.'), {
      status: 500,
      original: Object.assign(new Error('x'), { context: { response: { statusCode: 403 } } }),
    });
    expect(classifyReadError(masked)).toMatchObject({ transient: false, code: 'HTTP 403' });
    expect(transient({ cause: { code: 'CERT_HAS_EXPIRED' } })).toBe(false);
    expect(transient(new Error('Timeout reached making request to x'))).toBe(true);
    expect(classifyReadError(new Error('duplicate Function a')).code).toBeNull();
  });

  it('reads Retry-After from the header or RetryInfo', () => {
    expect(retryAfterMs('7', [])).toBe(7000);
    expect(retryAfterMs(new Date(10000).toUTCString(), [], 4000)).toBe(6000);
    expect(
      retryAfterMs(null, [
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12s' },
      ])
    ).toBe(12000);
    expect(retryAfterMs(null, undefined)).toBeNull();
  });

  it('removes personal data and credentials from texts', () => {
    const text = redact('a@b.kz +7 (701) 123-45-67 Bearer abc.def ya29.a0Af eyJhbGci.x.y');
    expect(text).not.toMatch(/b\.kz|701|abc\.def|a0Af|hbGci/);
  });
});

describe('Cloud Logging request', () => {
  const answer = (status: number, body: any, retryAfter: string | null = null) => {
    const request = vi.fn(async (_options: any) => ({
      status,
      body,
      response: { headers: { get: () => retryAfter } },
    }));
    return { request, writer: productionWriter({ createClient: () => ({ request }) } as any) };
  };

  it('charges only log reads to the Production project', async () => {
    const { request, writer } = answer(200, { entries: [] });
    await writer.post('logging', 'v2/entries:list', {});
    expect(request.mock.calls[0][0]).toMatchObject({
      headers: { 'x-goog-user-project': 'ski-school-8f3ca' },
      ignoreQuotaProject: true,
    });
    await writer.patch('run', 'v2/projects/ski-school-8f3ca/locations/us-central1/services/a', {});
    expect(request.mock.calls[1][0].headers).toBeUndefined();
    await expect(writer.post('logging', 'v2/entries:write', {})).rejects.toThrow(/unapproved/);
  });

  it('keeps the real status and Retry-After', async () => {
    const { writer } = answer(429, { error: { status: 'RESOURCE_EXHAUSTED' } }, '9');
    const error = await writer.post('logging', 'v2/entries:list', {}).catch((e: any) => e);
    expect(classifyReadError(error)).toEqual({
      transient: true,
      code: 'HTTP 429 RESOURCE_EXHAUSTED',
      retryAfterMs: 9000,
    });
  });
});

describe('observation window', () => {
  const T0 = Date.parse('2026-12-22T09:00:00Z');
  const run = (now: number, extra: any = {}) => {
    const clock = { t: now };
    const query = vi.fn(extra.query ?? (async () => []));
    return observe({
      query,
      services: [],
      releaseStart: new Date(T0).toISOString(),
      minutes: 30,
      now: () => clock.t,
      sleep: async (ms: number) => void (clock.t += ms),
      log: quiet,
      ...extra.options,
    }).then((result: any) => ({ result, query, waited: clock.t - now }));
  };

  it('covers the whole window before it passes', async () => {
    const { result, waited } = await run(T0 + 60000);
    expect(result).toMatchObject({ status: 'PASS', observedMinutes: 30 });
    expect(waited).toBe(30 * 60000);
    expect(Date.parse(result.coveredUntil)).toBeGreaterThanOrEqual(Date.parse(result.windowEnd));
  });

  it('reads an elapsed window from the logs instead of waiting for it again', async () => {
    const observeFrom = new Date(T0 + 60000).toISOString();
    const late = await run(T0 + 3 * 3600000, { options: { observeFrom } });
    expect(late.result.status).toBe('PASS');
    expect(late.waited).toBe(0);
    const early = await run(T0 + 11 * 60000, { options: { observeFrom } });
    expect(early.waited).toBe(20 * 60000);
  });

  it('keeps the baseline short when completion runs late', async () => {
    const observeFrom = new Date(T0).toISOString();
    const { query } = await run(T0 + 48 * 3600000, { options: { observeFrom } });
    expect((query.mock.calls as any)[0][0]).toContain('timestamp>="2026-12-22T08:30:00.000Z"');
  });

  it('does not pass on logs past their retention or on a truncated window', async () => {
    const old = await run(T0 + 40 * 24 * 3600000);
    expect(old.result.status).toBe('INCOMPLETE');
    expect(old.query).not.toHaveBeenCalled();
    const truncated = await run(T0, {
      query: async () => {
        throw new Error('error log window exceeds 20 pages');
      },
    });
    expect(truncated.result).toMatchObject({ status: 'INCOMPLETE', successfulQueries: 0 });
  });
});

it('verifies the approved index delta in the live state', () => {
  const index = {
    collectionGroup: 'a',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'x', order: 'ASCENDING' },
      { fieldPath: 'y', order: 'ASCENDING' },
    ],
  };
  const check = (state: string) =>
    verifyAgainstApproval({
      snapshot: { functions: {}, indexes: [{ ...index, name: 'n', state }] },
      approval: { phases: ['indexes'], indexDelta: [index], indexDeletes: ['gone'] },
      candidate: {},
    });
  expect(check('READY')).toEqual([]);
  expect(check('CREATING')).toHaveLength(1);
});
