import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  isChunkLoadError,
  registerChunkLoadRecovery,
  reloadForStaleChunk,
} from '../../src/lib/chunkLoadRecovery';

describe('isChunkLoadError', () => {
  it('detects stale dynamic import failures', () => {
    expect(
      isChunkLoadError(
        new Error(
          'Failed to fetch dynamically imported module: https://example.com/assets/PersonalCabinet-BTuwajtr.js'
        )
      )
    ).toBe(true);
  });

  it('ignores unrelated runtime errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });
});

describe('reloadForStaleChunk', () => {
  const request = vi.fn(async (_url: string, _options?: RequestInit) => new Response());
  const reloads = () => vi.mocked(window.location.reload).mock.calls.length;
  const release = (name: string) => {
    document.head.innerHTML = `<script type="module" src="/assets/${name}.js"></script>`;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    request.mockReset().mockImplementation(async () => new Response());
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('location', { reload: vi.fn(), origin: 'https://carve.test' });
  });

  afterEach(() => {
    document.head.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reloads once and blocks repeated reloads within cooldown', async () => {
    await reloadForStaleChunk();
    vi.advanceTimersByTime(1_000);
    await reloadForStaleChunk();
    expect(reloads()).toBe(1);
  });

  it('allows another reload after cooldown expires', async () => {
    await reloadForStaleChunk();
    vi.advanceTimersByTime(10_001);
    await reloadForStaleChunk();
    expect(reloads()).toBe(2);
  });

  it('reloads once when several files of the old release fail together', async () => {
    await Promise.all([reloadForStaleChunk(), reloadForStaleChunk(), reloadForStaleChunk()]);
    expect(reloads()).toBe(1);
  });

  it('never reloads one release twice, however long the file stays unavailable', async () => {
    release('index-a');
    await reloadForStaleChunk();
    vi.advanceTimersByTime(60 * 60_000);
    await reloadForStaleChunk();
    expect(reloads()).toBe(1);
    release('index-b');
    await reloadForStaleChunk();
    vi.advanceTimersByTime(60 * 60_000);
    release('index-a');
    await reloadForStaleChunk();
    expect(reloads()).toBe(2);
  });

  it('keeps the page when the browser is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await reloadForStaleChunk();
    expect(reloads()).toBe(0);
  });

  it('keeps the page when the server is unreachable and recovers when it answers again', async () => {
    release('index-a');
    request.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await reloadForStaleChunk();
    expect(reloads()).toBe(0);
    await reloadForStaleChunk();
    expect(reloads()).toBe(1);
  });

  it('does not wait for a silent server longer than three seconds', async () => {
    request.mockImplementation(
      (_url, options) =>
        new Promise((_done, fail) => {
          options?.signal?.addEventListener('abort', () => fail(new Error('aborted')));
        })
    );
    const attempt = reloadForStaleChunk();
    await vi.advanceTimersByTimeAsync(3_000);
    await attempt;
    expect(reloads()).toBe(0);
  });

  it('does not reload without a memory of earlier reloads', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    await reloadForStaleChunk();
    expect(reloads()).toBe(0);
  });

  it('replaces the stored copy of the failed file before the reload', async () => {
    const url = 'https://carve.test/assets/Auth-1.js';
    const attempt = reloadForStaleChunk(
      new Error(`Failed to fetch dynamically imported module: ${url}`)
    );
    expect(reloads()).toBe(0);
    await attempt;
    expect(request).toHaveBeenCalledWith(url, expect.objectContaining({ cache: 'reload' }));
    expect(reloads()).toBe(1);
  });

  it('starts on a failed import and leaves the error to the caller', async () => {
    registerChunkLoadRecovery();
    const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), {
      payload: new Error('Failed to fetch dynamically imported module'),
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    await vi.runAllTimersAsync();
    expect(reloads()).toBe(1);
  });
});
