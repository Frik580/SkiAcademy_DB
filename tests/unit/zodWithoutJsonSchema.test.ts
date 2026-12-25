import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { replaceGenerator } from '../../scripts/zodWithoutJsonSchemaPlugin.mjs';

const core = join(dirname(createRequire(import.meta.url).resolve('zod/package.json')), 'v4/core');
const names = (code: string) =>
  [...code.matchAll(/^export (?:const|function) (\w+)/gm)].map((match) => match[1]);

describe('Zod without the JSON Schema generator', () => {
  it.each(['to-json-schema.js', 'json-schema-processors.js'])(
    'keeps every export of %s, so validation code still links',
    (file) => {
      const original = readFileSync(join(core, file), 'utf8');
      const replaced = replaceGenerator(original);
      expect(names(original).length).toBeGreaterThan(3);
      expect(names(replaced)).toEqual(names(original));
      const lists = (code: string) => code.match(/^export \{.*$/gm) ?? [];
      expect(lists(replaced)).toEqual(lists(original));
    }
  );

  it('fails loudly instead of returning a wrong schema', () => {
    expect(replaceGenerator('export const toJSONSchema = 1;')).toContain('throw new Error');
  });

  it('stops the build when Zod changes these modules', () => {
    expect(() => replaceGenerator('const nothing = 1;')).toThrow('have changed');
  });
});
