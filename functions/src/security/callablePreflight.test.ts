import { describe, expect, it, vi } from 'vitest';
import { onCall } from 'firebase-functions/v2/https';
import { withCachedPreflight } from './callablePreflight';

type Http = Parameters<ReturnType<typeof onCall>>;

const ORIGINS = ['https://carve.example', 'https://staging.carve.example'];

async function send(origin: string, method = 'OPTIONS') {
  const run = vi.fn(async () => 'answer');
  const callable = withCachedPreflight(
    onCall({ cors: ORIGINS, region: 'us-central1', memory: '256MiB' }, run)
  );
  const headers = new Map<string, unknown>();
  let status = 200;
  await new Promise<void>((resolve) => {
    const response = {
      setHeader: (name: string, value: unknown) => headers.set(name.toLowerCase(), value),
      getHeader: (name: string) => headers.get(name.toLowerCase()),
      on: () => undefined,
      status: (code: number) => ((status = code), response),
      send: () => resolve(),
      end: () => resolve(),
      set statusCode(code: number) {
        status = code;
      },
    };
    const request = {
      method,
      headers: { origin, 'access-control-request-method': 'POST' },
      header: (name: string) => (name.toLowerCase() === 'origin' ? origin : undefined),
      body: {},
      on: () => undefined,
    };
    void callable(request as unknown as Http[0], response as unknown as Http[1]);
  });
  return { headers, run, status };
}

describe('CORS preflight of a callable', () => {
  it('may be reused by an allowed origin and does not run the callable', async () => {
    const { headers, run, status } = await send('https://carve.example');
    expect(status).toBe(204);
    expect(headers.get('access-control-allow-origin')).toBe('https://carve.example');
    expect(headers.get('access-control-max-age')).toBe('7200');
    expect(run).not.toHaveBeenCalled();
  });

  it('still allows no other origin', async () => {
    const { headers } = await send('https://other.example');
    expect(headers.get('access-control-allow-origin')).toBeFalsy();
  });

  it('adds nothing to the answer of a request itself', async () => {
    const { headers } = await send('https://carve.example', 'POST');
    expect(headers.has('access-control-max-age')).toBe(false);
  });

  it('keeps what the deployment reads from the callable', () => {
    const original = onCall({ region: 'us-central1', memory: '512MiB' }, () => 'answer');
    const callable = withCachedPreflight(original);
    expect(callable.run).toBe(original.run);
    type Deployed = { __endpoint: object; __trigger: object };
    const { __endpoint, __trigger } = callable as unknown as Deployed;
    expect(__endpoint).toBe((original as unknown as Deployed).__endpoint);
    expect(__endpoint).toMatchObject({ availableMemoryMb: 512, callableTrigger: {} });
    expect(__trigger).toEqual((original as unknown as Deployed).__trigger);
  });
});
