/**
 * Prepared AVIF/WebP variants of known design images, served by Hosting from
 * `/assets/media` without Cloud Functions. The manifest is written by
 * `scripts/generateStaticMedia.mjs`.
 *
 * Lookup is by the exact source URL. When an administrator saves another URL there is no
 * entry for it, and the caller keeps using the dynamic path (`/api/img` or the URL itself).
 */
import manifest from './staticMediaManifest.json';

const CARVE_ORIGIN = 'https://storage.yandexcloud.net/carve/';
const FALLBACK_WIDTH = 1024;

type ManifestEntry = {
  file: string;
  width: number;
  height: number;
  widths: number[];
  /** Modification time of the source the files were made from. */
  modified: string;
  /** Compressed copy of a video source. */
  video?: string;
};
const entries: Readonly<Record<string, ManifestEntry | undefined>> = manifest;

export interface StaticStill {
  /** WebP for browsers that ignore `<source>`. */
  src: string;
  avifSrcSet: string;
  webpSrcSet: string;
  width: number;
  height: number;
}

function entryOf(sourceUrl: string | undefined): ManifestEntry | undefined {
  if (!sourceUrl?.startsWith(CARVE_ORIGIN)) return undefined;
  const key = sourceUrl.slice(CARVE_ORIGIN.length);
  return Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** When the source of a prepared copy was last modified, or undefined without a copy. */
export function staticSourceModified(sourceUrl: string): number | undefined {
  const entry = entryOf(sourceUrl);
  return entry && Date.parse(entry.modified);
}

/** Compressed copy of a known video, served by Hosting. */
export function staticVideo(sourceUrl: string | undefined): string | undefined {
  const video = entryOf(sourceUrl)?.video;
  return video && `/assets/media/${video}`;
}

/**
 * Variants of a carve image, or the first-frame poster when the URL is a carve video.
 * `maxWidth` keeps small slots, such as cards on 3x phones, from picking the largest file.
 */
export function staticStill(
  sourceUrl: string | undefined,
  maxWidth = Infinity
): StaticStill | undefined {
  const entry = entryOf(sourceUrl);
  if (!entry) return undefined;
  const widths = entry.widths.filter((width) => width <= maxWidth);
  const url = (width: number, format: 'avif' | 'webp') =>
    `/assets/media/${entry.file}-${width}.${format}`;
  const srcSet = (format: 'avif' | 'webp') =>
    widths.map((width) => `${url(width, format)} ${width}w`).join(', ');
  return {
    src: url(widths.find((width) => width >= FALLBACK_WIDTH) ?? widths.at(-1)!, 'webp'),
    avifSrcSet: srcSet('avif'),
    webpSrcSet: srcSet('webp'),
    width: entry.width,
    height: entry.height,
  };
}
