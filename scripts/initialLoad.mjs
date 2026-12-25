import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';

/**
 * Agreed limit for the JavaScript a guest needs to see the public home page (CA-PERF-04). It counts
 * the entry, everything it imports statically and the dynamic chunks the first paint waits for.
 */
export const INITIAL_JS_LIMIT_KIB = 250;
const LANGUAGES = ['en', 'ru'];
const homeTexts = (language) => `src/lib/i18n/locales/${language}.home.ts`;
const otherTexts = (language) => `src/lib/i18n/locales/${language}.ts`;

/** Words that are also names of texts, but are used in the first download only as plain values. */
const PLAIN_VALUES = new Set([
  'clear',
  'delete',
  'done',
  'password',
  'phone',
  'refresh',
  'reset',
  'visibility',
]);

export function staticClosure(manifest, key, seen = new Set()) {
  if (seen.has(key)) return seen;
  if (!manifest[key]) throw new Error(`${key} is missing in the build manifest`);
  seen.add(key);
  for (const dependency of manifest[key].imports ?? []) staticClosure(manifest, dependency, seen);
  return seen;
}

/** Texts used by the first download that arrive only with the second dictionary. */
export function lateTexts(code, laterKeys, plainValues = PLAIN_VALUES) {
  const words = new Set([...code.matchAll(/["'`]([A-Za-z0-9_.]+)["'`]/g)].map((match) => match[1]));
  return laterKeys.filter((key) => words.has(key) && !plainValues.has(key));
}

export async function measureInitialLoad(directory) {
  const manifest = JSON.parse(await readFile(join(directory, '.vite/manifest.json'), 'utf8'));
  const entry = Object.keys(manifest).find((key) => manifest[key].isEntry);
  if (!entry) throw new Error('No Vite entry was found in the build manifest');
  const read = (file) => readFile(join(directory, file));
  const chunks = [...staticClosure(manifest, entry)];
  const texts = await Promise.all(
    LANGUAGES.map(async (language) => {
      const files = [...staticClosure(manifest, homeTexts(language))].filter(
        (key) => !chunks.includes(key)
      );
      return { files, sources: await Promise.all(files.map((key) => read(manifest[key].file))) };
    })
  );
  // One of the languages is loaded; the larger one decides.
  const largest = texts.reduce((a, b) =>
    gzipSync(Buffer.concat(a.sources)).length > gzipSync(Buffer.concat(b.sources)).length ? a : b
  );
  const sources = [
    ...(await Promise.all(chunks.map((key) => read(manifest[key].file)))),
    ...largest.sources,
  ];
  const sum = (size) => sources.reduce((total, source) => total + size(source), 0);
  const later = await import(pathToFileURL(join(directory, manifest[otherTexts('en')].file)).href);
  return {
    files: [...chunks, ...largest.files].map((key) => manifest[key].file),
    raw: sum((source) => source.length),
    gzip: sum((source) => gzipSync(source).length),
    brotli: sum((source) => brotliCompressSync(source).length),
    lateTexts: lateTexts(sources.join('\n'), Object.keys(later.default)),
  };
}
