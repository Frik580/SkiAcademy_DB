// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { lateTexts, measureInitialLoad } from '../../scripts/initialLoad.mjs';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function build(files: Record<string, string>, manifest: Record<string, unknown>) {
  const directory = await mkdtemp(join(tmpdir(), 'initial-load-'));
  directories.push(directory);
  await mkdir(join(directory, '.vite'));
  await writeFile(join(directory, '.vite/manifest.json'), JSON.stringify(manifest));
  for (const [name, source] of Object.entries(files))
    await writeFile(join(directory, name), source);
  return directory;
}

const files = {
  'index.js': 'console.log(t("title"))',
  'shared.js': 'export const shared = 1',
  'deep.js': 'export const deep = 2',
  'route.js': 'export const route = "never counted"',
  'en.home.js': 'export default {title:"Title"}',
  'ru.home.js': 'export default {title:"Длинный заголовок"}',
  'en.mjs': 'export default {wallet:"Wallet"}',
};
const manifest = {
  'index.html': {
    file: 'index.js',
    isEntry: true,
    imports: ['_shared.js'],
    dynamicImports: ['src/route.ts'],
  },
  '_shared.js': { file: 'shared.js', imports: ['_deep.js'] },
  '_deep.js': { file: 'deep.js' },
  'src/route.ts': { file: 'route.js' },
  'src/lib/i18n/locales/en.home.ts': { file: 'en.home.js' },
  'src/lib/i18n/locales/ru.home.ts': { file: 'ru.home.js' },
  'src/lib/i18n/locales/en.ts': { file: 'en.mjs' },
};

describe('initial load measurement', () => {
  it('counts the entry, transitive static imports and the larger language, not the routes', async () => {
    const load = await measureInitialLoad(await build(files, manifest));
    expect(load.files).toEqual(['index.js', 'shared.js', 'deep.js', 'ru.home.js']);
    expect(load.gzip).toBe(
      load.files.reduce((sum, name) => sum + gzipSync(files[name as keyof typeof files]).length, 0)
    );
    expect(load.lateTexts).toEqual([]);
  });

  it('finds a text of the first screen that is only in the second dictionary', async () => {
    const load = await measureInitialLoad(
      await build({ ...files, 'shared.js': 'export const label = t("wallet")' }, manifest)
    );
    expect(load.lateTexts).toEqual(['wallet']);
    expect(lateTexts('t("phone")', ['phone'], new Set(['phone']))).toEqual([]);
  });

  it('fails instead of passing when the build has an unknown shape', async () => {
    const directory = await build(files, { 'index.html': manifest['index.html'] });
    await expect(measureInitialLoad(directory)).rejects.toThrow('missing in the build manifest');
  });
});
