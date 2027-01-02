// CA-OPS-01: per-Function source fingerprints computed from Git trees.
//
// A Gen 2 Function runs only the source archive it was built from. A Function that is not
// redeployed therefore keeps running its own commit. To prove that skipping a Function is
// safe, the fingerprint of the Function at its deployed commit must equal the fingerprint at
// the candidate commit. The fingerprint covers everything that can change its behaviour:
//   - the export statement in functions/src/index.ts and every top-level declaration it uses;
//   - every top-level statement of index.ts that runs for all Functions (side effects);
//   - the transitive closure of modules it imports, statically or with import() (by Git blob id);
//   - global build inputs (dependencies, shared-domain, build scripts, Firebase config);
//   - its own manifest entry, its runtime profile and the manifest globals.
// Anything that cannot be resolved makes the Function UNKNOWN, which the planner treats as
// changed. Nothing here talks to the network.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { posix } from 'node:path';

const require = createRequire(import.meta.url);
const INDEX = 'functions/src/index.ts';
const SOURCE_ROOT = 'functions/src/';
// Build-generated modules are not in Git. Their content is the release provenance only.
const GENERATED = /^functions\/src\/generated\//;
export const GLOBAL_FILES = [
  'functions/package.json',
  'functions/package-lock.json',
  'functions/tsconfig.json',
  'functions/scripts/bundleFunctions.cjs',
  // Runs before the bundle in every Function, outside the imports of index.ts.
  'functions/src/observability/sourceMappedStacks.ts',
  'functions/shared-domain/package.json',
  'scripts/writeFunctionsProvenance.mjs',
];
export const GLOBAL_PREFIXES = ['packages/shared-domain/'];
const MANIFEST = 'scripts/productionIdentity.json';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + stableStringify(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value ?? null);
}

// Reads files of any commit through one `git cat-file --batch` per request.
export function createGitTreeReader(cwd = process.cwd(), exec = execFileSync) {
  const git = (args, input) =>
    exec('git', args, {
      cwd,
      input,
      encoding: input === undefined ? 'utf8' : undefined,
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  const trees = new Map();
  return {
    hasCommit(sha) {
      try {
        return git(['cat-file', '-t', sha]).trim() === 'commit';
      } catch {
        return false;
      }
    },
    // Map of path -> blob id for the whole commit.
    tree(sha) {
      if (!trees.has(sha)) {
        const out = git(['ls-tree', '-r', '-z', '--full-tree', sha]);
        const files = new Map();
        for (const entry of out.split('\0').filter(Boolean)) {
          const tab = entry.indexOf('\t');
          const [, type, oid] = entry.slice(0, tab).split(' ');
          if (type === 'blob') files.set(entry.slice(tab + 1), oid);
        }
        trees.set(sha, files);
      }
      return trees.get(sha);
    },
    blobs(oids) {
      const unique = [...new Set(oids)];
      const result = new Map();
      if (!unique.length) return result;
      const out = git(['cat-file', '--batch'], unique.join('\n') + '\n');
      let offset = 0;
      for (const oid of unique) {
        const end = out.indexOf(10, offset);
        const header = out.subarray(offset, end).toString('utf8').split(' ');
        if (header[1] === 'missing') throw new Error('missing blob ' + oid);
        const size = Number(header[2]);
        result.set(oid, out.subarray(end + 1, end + 1 + size).toString('utf8'));
        offset = end + 1 + size + 1;
      }
      return result;
    },
    diff(from, to) {
      return git(['diff', '--name-only', '--no-renames', from, to])
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    },
  };
}

function resolveModule(from, specifier, files) {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const stem = base.replace(/\.(c|m)?js$/, '');
  for (const candidate of [
    base,
    stem + '.ts',
    stem + '.tsx',
    stem + '.d.ts',
    base + '.json',
    stem + '/index.ts',
    stem + '/index.tsx',
  ]) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

function moduleClosure(entry, files, read, ts) {
  const seen = new Set();
  const unresolved = new Set();
  const external = new Set();
  const pending = [entry];
  while (pending.length) {
    const path = pending.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    if (!/\.(ts|tsx|js|cjs|mjs)$/.test(path)) continue;
    const info = ts.preProcessFile(read(path), true, true);
    for (const { fileName } of info.importedFiles) {
      if (!fileName.startsWith('.')) {
        external.add(fileName);
        continue;
      }
      const target = resolveModule(path, fileName, files);
      if (target) pending.push(target);
      else {
        const wanted = posix.normalize(posix.join(posix.dirname(path), fileName));
        if (!GENERATED.test(wanted)) unresolved.add(path + ' -> ' + fileName);
      }
    }
  }
  return { files: [...seen].sort(), unresolved: [...unresolved].sort(), external };
}

function topLevelModel(source, ts) {
  const file = ts.createSourceFile(INDEX, source, ts.ScriptTarget.ES2022, true);
  const declarations = new Map(); // local name -> statement index
  const imports = new Map(); // local name -> specifier
  const exportsByName = new Map(); // exported name -> { statement, specifier?, local? }
  const ambient = []; // statements that run for every Function
  const sideEffects = []; // specifiers of `import './module'`, which runs for every Function too
  const has = (node, kind) => node.modifiers?.some((m) => m.kind === kind);
  file.statements.forEach((statement, index) => {
    if (ts.isImportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (!clause) {
        sideEffects.push(specifier);
        return ambient.push(index);
      }
      if (clause.name) imports.set(clause.name.text, { specifier, index });
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        imports.set(bindings.name.text, { specifier, index });
      else if (bindings)
        for (const element of bindings.elements)
          imports.set(element.name.text, { specifier, index });
      return;
    }
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) return ambient.push(index); // export * is never isolated
      for (const element of statement.exportClause.elements)
        exportsByName.set(element.name.text, {
          index,
          specifier: statement.moduleSpecifier?.text,
          local: (element.propertyName ?? element.name).text,
        });
      return;
    }
    const exported = has(statement, ts.SyntaxKind.ExportKeyword);
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) return ambient.push(index);
        declarations.set(declaration.name.text, index);
        if (exported) exportsByName.set(declaration.name.text, { index });
      }
      return;
    }
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement)) &&
      statement.name
    ) {
      declarations.set(statement.name.text, index);
      if (exported) exportsByName.set(statement.name.text, { index });
      return;
    }
    ambient.push(index);
  });
  const identifiers = (index) => {
    const names = new Set();
    const visit = (node) => {
      if (ts.isIdentifier(node)) names.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(file.statements[index]);
    return names;
  };
  // Specifiers of import() inside a statement; null when a specifier is not a literal.
  const lazyImports = (index) => {
    const found = [];
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [target] = node.arguments;
        found.push(target && ts.isStringLiteralLike(target) ? target.text : null);
      }
      ts.forEachChild(node, visit);
    };
    visit(file.statements[index]);
    return found;
  };
  return {
    text: (index) => file.statements[index].getText(file),
    declarations,
    imports,
    exportsByName,
    ambient,
    sideEffects,
    identifiers,
    lazyImports,
  };
}

function manifestParts(raw) {
  const manifest = JSON.parse(raw);
  const { functions = {}, profiles = [], ...globals } = manifest;
  return { functions, profiles, globals };
}

function globalInputs(sha, files, read) {
  const parts = [];
  for (const path of GLOBAL_FILES) parts.push(path + '=' + (files.get(path) ?? 'absent'));
  for (const [path, oid] of [...files].sort(([a], [b]) => (a < b ? -1 : 1)))
    if (GLOBAL_PREFIXES.some((prefix) => path.startsWith(prefix))) parts.push(path + '=' + oid);
  const firebase = files.has('firebase.json') ? JSON.parse(read('firebase.json')) : {};
  parts.push('firebase.functions=' + stableStringify(firebase.functions ?? null));
  // The root package is a file: dependency of Functions. Its scripts are release tooling.
  if (files.has('package.json')) {
    const { scripts: _scripts, ...rootPackage } = JSON.parse(read('package.json'));
    parts.push('package.json=' + stableStringify(rootPackage));
  }
  if (files.has(MANIFEST))
    parts.push('manifest=' + stableStringify(manifestParts(read(MANIFEST)).globals));
  return sha256(parts.join('\n'));
}

// Returns { sha, global, functions: { [id]: { hash, unknown?: reason } } }.
export function computeFunctionFingerprints({ reader, sha, ids }) {
  const ts = require('typescript');
  const files = reader.tree(sha);
  const contents = new Map();
  const read = (path) => {
    if (!contents.has(path)) {
      const oid = files.get(path);
      if (!oid) throw new Error('missing file ' + path + ' at ' + sha);
      contents.set(path, reader.blobs([oid]).get(oid));
    }
    return contents.get(path);
  };
  // Prefetch everything under functions/src and the global inputs in one batch.
  const prefetch = [...files].filter(
    ([path]) =>
      path.startsWith(SOURCE_ROOT) ||
      GLOBAL_FILES.includes(path) ||
      path === 'firebase.json' ||
      path === 'package.json' ||
      path === MANIFEST
  );
  const blobs = reader.blobs(prefetch.map(([, oid]) => oid));
  for (const [path, oid] of prefetch) contents.set(path, blobs.get(oid));

  const global = globalInputs(sha, files, read);
  const result = { sha, global, functions: {} };
  if (!files.has(INDEX)) {
    for (const id of ids) result.functions[id] = { hash: null, unknown: 'missing ' + INDEX };
    return result;
  }
  const model = topLevelModel(read(INDEX), ts);
  const manifest = files.has(MANIFEST) ? manifestParts(read(MANIFEST)) : null;
  const closureCache = new Map();
  const closureOf = (specifier) => {
    if (!closureCache.has(specifier)) {
      const target = resolveModule(INDEX, specifier, files);
      closureCache.set(
        specifier,
        target
          ? moduleClosure(target, files, read, ts)
          : GENERATED.test(posix.normalize(posix.join('functions/src', specifier)))
            ? { files: [], unresolved: [], external: new Set() }
            : { files: [], unresolved: [INDEX + ' -> ' + specifier], external: new Set() }
      );
    }
    return closureCache.get(specifier);
  };

  for (const id of ids) {
    const exported = model.exportsByName.get(id);
    if (!exported) {
      result.functions[id] = { hash: null, unknown: 'no export ' + id };
      continue;
    }
    const statements = new Set(model.ambient);
    const modules = new Set();
    const unresolved = [];
    const external = new Set();
    const addSpecifier = (specifier) => {
      if (!specifier.startsWith('.')) return external.add(specifier);
      const closure = closureOf(specifier);
      closure.files.forEach((f) => modules.add(f));
      unresolved.push(...closure.unresolved);
      closure.external.forEach((e) => external.add(e));
    };
    model.sideEffects.forEach(addSpecifier);
    statements.add(exported.index);
    if (exported.specifier) addSpecifier(exported.specifier);
    const queue = [...statements];
    if (exported.local && !exported.specifier) queue.push(exported.local);
    const visitedNames = new Set();
    while (queue.length) {
      const item = queue.pop();
      const names = typeof item === 'number' ? model.identifiers(item) : new Set([item]);
      for (const name of names) {
        if (visitedNames.has(name)) continue;
        visitedNames.add(name);
        const imported = model.imports.get(name);
        if (imported) {
          statements.add(imported.index);
          addSpecifier(imported.specifier);
        }
        const declared = model.declarations.get(name);
        if (declared !== undefined && !statements.has(declared)) {
          statements.add(declared);
          queue.push(declared);
        }
      }
    }
    for (const index of statements)
      for (const specifier of model.lazyImports(index))
        if (specifier === null) unresolved.push(INDEX + ' -> import() of an expression');
        else addSpecifier(specifier);
    if (unresolved.length) {
      result.functions[id] = { hash: null, unknown: 'unresolved ' + unresolved[0] };
      continue;
    }
    const entry = manifest?.functions[id];
    const parts = [
      'global=' + global,
      'manifest=' + stableStringify(entry ?? null),
      'profile=' + stableStringify(entry ? manifest.profiles[entry.profile] : null),
      ...[...statements].sort((a, b) => a - b).map((index) => 'stmt=' + model.text(index)),
      ...[...modules].sort().map((path) => 'file=' + path + '=' + files.get(path)),
      ...[...external].sort().map((name) => 'pkg=' + name),
    ];
    result.functions[id] = { hash: sha256(parts.join('\n')), files: [...modules].sort() };
  }
  return result;
}
