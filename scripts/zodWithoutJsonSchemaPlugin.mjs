/**
 * Zod attaches its JSON Schema generator to every schema, so a bundler cannot drop it although the
 * browser never generates JSON Schema. Validation does not use these two modules: they are replaced
 * by functions that report the missing feature. Tests and Cloud Functions keep the original Zod.
 */
const GENERATORS = /[\\/]zod[\\/]v4[\\/]core[\\/](to-json-schema|json-schema-processors)\.js$/;

export function replaceGenerator(code) {
  const names = [...code.matchAll(/^export (?:const|function) (\w+)/gm)].map((match) => match[1]);
  if (names.length === 0)
    throw new Error('Zod JSON Schema modules have changed. Check the plugin.');
  const aliases = /^export \{ processSchema as process \};$/m.test(code)
    ? ['export { processSchema as process };']
    : [];
  return [
    "const unavailable = () => { throw new Error('JSON Schema generation is not part of this build'); };",
    // `create…Method` factories run while a schema is inspected; only their result may fail.
    ...names.map(
      (name) =>
        `export const ${name} = ${/^create\w+Method$/.test(name) ? '() => unavailable' : 'unavailable'};`
    ),
    ...aliases,
  ].join('\n');
}

export function zodWithoutJsonSchemaPlugin() {
  let replaced;
  return {
    name: 'zod-without-json-schema',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      replaced = new Set();
    },
    transform(code, id) {
      const generator = GENERATORS.exec(id.replace(/\?.*$/, ''))?.[1];
      if (!generator) return null;
      replaced.add(generator);
      return { code: replaceGenerator(code), map: null };
    },
    buildEnd(error) {
      if (!error && replaced.size !== 2) {
        this.warn('Zod JSON Schema modules were not found: the first download has grown.');
      }
    },
  };
}
