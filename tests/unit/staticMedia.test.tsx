import { existsSync, readFileSync } from 'node:fs';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { staticStill, staticVideo } from '../../src/lib/staticMedia';
import manifest from '../../src/lib/staticMediaManifest.json';
import { StaticPicture } from '../../src/ui/StaticPicture';

const CARVE = 'https://storage.yandexcloud.net/carve/';

describe('staticStill', () => {
  it('has every referenced file, below the immutable Hosting path', () => {
    for (const key of Object.keys(manifest)) {
      const still = staticStill(CARVE + key)!;
      const urls = [still.src, ...`${still.avifSrcSet}, ${still.webpSrcSet}`.split(', ')].map(
        (candidate) => candidate.split(' ')[0]
      );
      for (const url of urls) {
        expect(url).toMatch(/^\/assets\/media\/[\w-]+-[0-9a-f]{10}-\d+\.(avif|webp)$/);
        expect(existsSync(`public${url}`), url).toBe(true);
      }
    }
    const { hosting } = JSON.parse(readFileSync('firebase.json', 'utf8'));
    const mediaUrl = staticStill(CARVE + Object.keys(manifest)[0])!.src;
    const cacheRules = hosting.headers.filter(
      (rule: { regex: string; headers: Array<{ key: string }> }) =>
        new RegExp(rule.regex, 'u').test(mediaUrl) &&
        rule.headers.some(({ key }) => key === 'Cache-Control')
    );
    expect(cacheRules).toHaveLength(1);
    expect(cacheRules[0].headers[0].value).toContain('immutable');
  });

  it('has the compressed copy of the hero video, smaller than its source', () => {
    const url = staticVideo(`${CARVE}images/girl.mp4`)!;
    expect(url).toMatch(/^\/assets\/media\/girl-[0-9a-f]{10}\.mp4$/);
    const file = readFileSync(`public${url}`);
    expect(file.length).toBeLessThan(2_000_000);
    // The index precedes the data, so playback starts before the whole file arrives.
    expect(file.indexOf('moov')).toBeLessThan(file.indexOf('mdat'));
    expect(staticVideo(`${CARVE}images/girl.mp4?v=2`)).toBeUndefined();
    expect(staticVideo(`${CARVE}images/group.png`)).toBeUndefined();
  });

  it('never upscales the source', () => {
    for (const { width, widths } of Object.values(manifest)) {
      expect(Math.max(...widths)).toBeLessThanOrEqual(width);
    }
  });

  it('caps the candidates for small slots', () => {
    const card = staticStill(`${CARVE}courses/carve.jpg`, 1024)!;
    expect(card.avifSrcSet).toContain('1024w');
    expect(`${card.avifSrcSet} ${card.webpSrcSet} ${card.src}`).not.toContain('1920');
  });

  it('matches only the exact source URL', () => {
    expect(staticStill(`${CARVE}images/group.png`)).toBeDefined();
    for (const url of [
      undefined,
      '',
      `${CARVE}images/group-v2.png`,
      `${CARVE}images/group.png?v=2`,
      `${CARVE}constructor`,
      'https://evil.example/carve/images/group.png',
    ]) {
      expect(staticStill(url)).toBeUndefined();
    }
  });
});

describe('StaticPicture', () => {
  const fallback = <img alt="dynamic" src="/dynamic.png" />;

  it('renders the dynamic fallback for an unknown source', () => {
    const { container } = render(
      <StaticPicture still={undefined} sizes="100vw" fallback={fallback} />
    );
    expect(container.querySelector('picture')).toBeNull();
    expect(container.querySelector('img')).toHaveAttribute('src', '/dynamic.png');
  });

  it('switches to the fallback when a file fails and recovers with another source', () => {
    const view = (key: string) => (
      <StaticPicture still={staticStill(CARVE + key)} sizes="100vw" fallback={fallback} />
    );
    const { container, rerender } = render(view('images/group.png'));
    expect(container.querySelectorAll('picture source')).toHaveLength(2);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toHaveAttribute('src', '/dynamic.png');
    rerender(view('images/about.jpg'));
    expect(container.querySelector('img')?.getAttribute('src')).toContain('/about-');
  });
});
