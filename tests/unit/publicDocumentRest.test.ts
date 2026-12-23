import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appCheck = vi.hoisted(() => ({ token: vi.fn() }));
vi.mock('../../src/infrastructure/firebase/firebaseApp', () => ({
  app: { options: { projectId: 'demo-rest', apiKey: 'demo-key' } },
}));
vi.mock('../../src/infrastructure/firebase/webAppCheck', () => ({
  getWebAppCheckToken: appCheck.token,
}));

const load = () => import('../../src/infrastructure/firebase/publicDocumentRest');
const request = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_USE_FIREBASE_EMULATORS', 'false');
  vi.stubEnv('VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY', '');
  vi.stubGlobal('fetch', request);
  request.mockReset();
  appCheck.token.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('public document over REST', () => {
  it('decodes a document the way the SDK presents it', async () => {
    const { decodeFields } = await load();
    expect(
      decodeFields({
        text: { stringValue: 'a' },
        whole: { integerValue: '25000' },
        part: { doubleValue: 4.5 },
        yes: { booleanValue: true },
        none: { nullValue: null },
        at: { timestampValue: '2026-12-23T10:00:00.123456789Z' },
        round: { timestampValue: '2026-12-23T10:00:00Z' },
        list: { arrayValue: { values: [{ integerValue: '1' }, { mapValue: {} }] } },
        empty: { arrayValue: {} },
      })
    ).toEqual({
      text: 'a',
      whole: 25_000,
      part: 4.5,
      yes: true,
      none: null,
      at: { seconds: Date.UTC(2026, 11, 23, 10) / 1000, nanoseconds: 123_456_789 },
      round: { seconds: Date.UTC(2026, 11, 23, 10) / 1000, nanoseconds: 0 },
      list: [1, {}],
      empty: [],
    });
  });

  it.each([{ referenceValue: 'x' }, { bytesValue: 'x' }, {}])(
    'rejects a value it cannot present: %j',
    async (value) => {
      const { decodeFields } = await load();
      expect(() => decodeFields({ value })).toThrow('Unsupported Firestore value');
    }
  );

  it('reads as a guest and never from a stored copy', async () => {
    request.mockResolvedValue(json({ fields: { a: { stringValue: 'b' } } }));
    const { readPublicDocument } = await load();
    await expect(readPublicDocument('public_read_models/home')).resolves.toEqual({
      exists: true,
      data: { a: 'b' },
    });
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe(
      'https://firestore.googleapis.com/v1/projects/demo-rest/databases/(default)/documents/public_read_models/home?key=demo-key'
    );
    expect(init).toEqual({
      cache: 'no-store',
      credentials: 'omit',
      signal: expect.any(AbortSignal),
    });
    expect(appCheck.token).not.toHaveBeenCalled();
  });

  it('sends the App Check token when the build uses App Check', async () => {
    vi.stubEnv('VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY', 'site-key');
    appCheck.token.mockResolvedValue('token');
    request.mockResolvedValue(json({}));
    const { readPublicDocument } = await load();
    await readPublicDocument('a/b');
    expect(request.mock.calls[0]![1].headers).toEqual({ 'X-Firebase-AppCheck': 'token' });
  });

  it('tells a missing document from a failed request', async () => {
    const { readPublicDocument } = await load();
    request.mockResolvedValueOnce(json({ error: { status: 'NOT_FOUND' } }, 404));
    await expect(readPublicDocument('a/b')).resolves.toEqual({ exists: false });
    request.mockResolvedValueOnce(new Response('<html></html>', { status: 404 }));
    await expect(readPublicDocument('a/b')).rejects.toMatchObject({ status: 404 });
    request.mockResolvedValueOnce(json({ error: { status: 'PERMISSION_DENIED' } }, 403));
    await expect(readPublicDocument('a/b')).rejects.toMatchObject({ status: 403 });
  });

  it('gives up on a server that never answers, so the caller can use the SDK', async () => {
    vi.useFakeTimers();
    request.mockImplementation(
      (_url: string, options: RequestInit) =>
        new Promise((_done, fail) => {
          options.signal?.addEventListener('abort', () => fail(new Error('aborted')));
        })
    );
    const { readPublicDocument } = await load();
    const read = expect(readPublicDocument('a/b')).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(6_000);
    await read;
  });

  describe('while App Check is pending', () => {
    let resolveToken: (token: string) => void;
    beforeEach(() => {
      vi.stubEnv('VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY', 'key');
      appCheck.token.mockReturnValue(new Promise((done) => (resolveToken = done)));
      request.mockImplementation(async () => json({}));
    });
    const tokenArrives = async () => {
      resolveToken('token');
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    };

    it('fails a cancelled read at once and never sends it', async () => {
      const { prefetchPublicDocument, takePublicDocument } = await load();
      prefetchPublicDocument('a/b');
      const owner = new AbortController();
      const read = expect(takePublicDocument('a/b', owner.signal)).rejects.toThrow('cancelled');
      owner.abort();
      await read;
      await tokenArrives();
      expect(request).not.toHaveBeenCalled();
    });

    it('fails at the time limit and sends nothing when the token comes later', async () => {
      vi.useFakeTimers();
      const { readPublicDocument } = await load();
      const read = expect(readPublicDocument('a/b')).rejects.toThrow('cancelled');
      await vi.advanceTimersByTimeAsync(6_000);
      await read;
      await tokenArrives();
      expect(request).not.toHaveBeenCalled();
    });

    it('never sends a discarded early read', async () => {
      const { discardPublicDocument, prefetchPublicDocument } = await load();
      prefetchPublicDocument('a/b');
      discardPublicDocument('a/b');
      discardPublicDocument('a/b');
      await tokenArrives();
      expect(request).not.toHaveBeenCalled();
    });

    it('does not touch a read that already has an owner', async () => {
      const { discardPublicDocument, prefetchPublicDocument, takePublicDocument } = await load();
      prefetchPublicDocument('a/b');
      const read = takePublicDocument('a/b');
      discardPublicDocument('a/b');
      await tokenArrives();
      await expect(read).resolves.toEqual({ exists: true, data: {} });
      expect(request).toHaveBeenCalledTimes(1);
    });
  });

  it('uses an early request once, and not when it is old', async () => {
    vi.useFakeTimers();
    request.mockImplementation(async () => json({}));
    const { prefetchPublicDocument, takePublicDocument } = await load();
    prefetchPublicDocument('a/b');
    await takePublicDocument('a/b');
    expect(request).toHaveBeenCalledTimes(1);
    await takePublicDocument('a/b');
    expect(request).toHaveBeenCalledTimes(2);
    prefetchPublicDocument('a/b');
    vi.advanceTimersByTime(10_001);
    await takePublicDocument('a/b');
    expect(request).toHaveBeenCalledTimes(4);
  });
});
