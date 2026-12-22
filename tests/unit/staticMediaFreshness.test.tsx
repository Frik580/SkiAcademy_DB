import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const GROUP = 'https://storage.yandexcloud.net/carve/images/group.png';
const VIDEO = 'https://storage.yandexcloud.net/carve/images/girl.mp4';
const LATER = Date.parse('2030-01-02T03:04:05Z');
const STORAGE_KEY = 'carve_replaced_media';

/** A fresh module graph is a new page load. */
async function openPage(modified: number | undefined) {
  vi.resetModules();
  const { probeLastModified } = await import('../../src/lib/staticMediaProbe');
  const probe = vi.mocked(probeLastModified).mockReset().mockResolvedValue(modified);
  const { useCurrentMedia } = await import('../../src/lib/staticMediaFreshness');
  const media = await import('../../src/lib/staticMedia');
  const { optimizedImageUrl } = await import('../../src/lib/optimizedImageUrl');
  const Probe = ({ url }: { url: string }) => {
    const current = useCurrentMedia([url])(url);
    return (
      <img
        alt=""
        src={
          media.staticVideo(current) ??
          media.staticStill(current)?.src ??
          optimizedImageUrl(current, 960)
        }
      />
    );
  };
  const view = (url: string) => render(<Probe url={url} />).container.querySelector('img')!;
  return { probe, view, ...media };
}

const src = (image: HTMLElement) => image.getAttribute('src');
const passDelay = () => act(() => vi.advanceTimersByTimeAsync(2000));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_IMAGE_PROXY', 'true');
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('replaced source files', () => {
  it('keeps the prepared copy while the source is unchanged', async () => {
    const page = await openPage(undefined);
    page.probe.mockResolvedValue(page.staticSourceModified(GROUP));
    const image = page.view(GROUP);
    await passDelay();
    expect(page.probe).toHaveBeenCalledOnce();
    expect(src(image)).toMatch(/^\/assets\/media\/group-/);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it.each([GROUP, VIDEO])('shows the replaced file without a release: %s', async (url) => {
    const first = await openPage(LATER);
    const image = first.view(url);
    expect(src(image)).toMatch(/^\/assets\/media\//);
    await passDelay();
    // Neither the prepared copy nor the permanent /api/img copy may be used.
    expect(src(image)).toBe(`${url}?v=${LATER}`);

    const second = await openPage(LATER);
    expect(src(second.view(url))).toBe(`${url}?v=${LATER}`);
    const third = await openPage(LATER + 1000);
    const again = third.view(url);
    await passDelay();
    expect(src(again)).toBe(`${url}?v=${LATER + 1000}`);
  });

  it('returns to the prepared copy after a release that contains the replacement', async () => {
    const { staticSourceModified } = await openPage(undefined);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ [GROUP]: staticSourceModified(GROUP) }));
    const page = await openPage(undefined);
    expect(src(page.view(GROUP))).toMatch(/^\/assets\/media\/group-/);
  });

  it('keeps the prepared copy when the source cannot be checked', async () => {
    localStorage.setItem(STORAGE_KEY, 'broken');
    const page = await openPage(undefined);
    const image = page.view(GROUP);
    await passDelay();
    expect(src(image)).toMatch(/^\/assets\/media\/group-/);
  });

  it('checks each source once and never checks other URLs', async () => {
    const page = await openPage(undefined);
    page.view(GROUP);
    page.view(GROUP);
    // A cover uploaded in the admin panel lives in Firebase Storage and has no prepared copy.
    const uploaded =
      'https://firebasestorage.googleapis.com/v0/b/x/o/courses%2Fcover.webp?alt=media';
    expect(src(page.view(uploaded))).toBe(uploaded);
    await passDelay();
    expect(page.probe).toHaveBeenCalledOnce();
    expect(page.probe).toHaveBeenCalledWith(GROUP);
  });
});

describe('probeLastModified', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for one byte and treats errors as unknown', async () => {
    vi.useRealTimers();
    const { probeLastModified } = await vi.importActual<
      typeof import('../../src/lib/staticMediaProbe')
    >('../../src/lib/staticMediaProbe');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 206,
      headers: new Headers({ 'last-modified': new Date(LATER).toUTCString() }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await waitFor(async () => expect(await probeLastModified(GROUP)).toBe(LATER));
    expect(fetchMock).toHaveBeenCalledWith(
      GROUP,
      expect.objectContaining({ headers: { Range: 'bytes=0-0' }, cache: 'no-store' })
    );
    fetchMock.mockRejectedValue(new Error('offline'));
    expect(await probeLastModified(GROUP)).toBeUndefined();
  });
});
