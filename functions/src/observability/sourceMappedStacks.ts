import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Stack traces of the bundled code point to the source files.
 *
 * `process.setSourceMapsEnabled()` keeps the whole decoded map in memory, over 40 MB after the
 * first error, and most Functions have 256 MB. Here the map is read only for a stack with an
 * unknown position, scanned once and released. Found positions are remembered.
 */
const DIGITS = new Uint8Array(128);
[...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].forEach((char, value) => {
  DIGITS[char.charCodeAt(0)] = value;
});
const REMEMBERED_POSITIONS = 2000;

export interface SourceMapFile {
  readonly sources: readonly string[];
  readonly mappings: string;
}
interface Position {
  readonly line: number;
  readonly column: number;
}

/** Original `source:line:column` of each generated position, all 1-based as in a stack. */
export function locateSources(
  { sources, mappings }: SourceMapFile,
  positions: readonly Position[]
): (string | undefined)[] {
  const found = new Array<string | undefined>(positions.length);
  const wanted = positions
    .map((position, index) => ({ ...position, index }))
    .sort((a, b) => a.line - b.line || a.column - b.column);
  let next = 0;
  let line = 1;
  let column = 0;
  let source = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let closest: string | undefined;
  // The values of the last segment are formatted only when a wanted position is passed.
  let segment: readonly [number, number, number] | undefined;
  const describe = () => segment && `${sources[segment[0]]}:${segment[1] + 1}:${segment[2] + 1}`;

  for (let at = 0; next < wanted.length;) {
    const char = mappings.charCodeAt(at);
    if (at >= mappings.length || char === 59 /* ; */) {
      closest = describe();
      while (next < wanted.length && wanted[next].line === line) {
        found[wanted[next].index] = closest;
        next += 1;
      }
      if (at >= mappings.length) break;
      line += 1;
      column = 0;
      segment = undefined;
      at += 1;
      continue;
    }
    if (char === 44 /* , */) {
      at += 1;
      continue;
    }
    const fields = [0, 0, 0, 0, 0];
    let count = 0;
    while (at < mappings.length) {
      const code = mappings.charCodeAt(at);
      if (code === 44 || code === 59) break;
      let value = 0;
      let shift = 0;
      let digit;
      do {
        digit = DIGITS[mappings.charCodeAt(at)];
        value |= (digit & 31) << shift;
        shift += 5;
        at += 1;
      } while (digit & 32);
      fields[count] = value & 1 ? -(value >> 1) : value >> 1;
      count += 1;
    }
    column += fields[0];
    while (next < wanted.length && wanted[next].line === line && wanted[next].column - 1 < column) {
      found[wanted[next].index] = describe();
      next += 1;
    }
    if (count >= 4) {
      source += fields[1];
      sourceLine += fields[2];
      sourceColumn += fields[3];
      segment = [source, sourceLine, sourceColumn];
    } else {
      segment = undefined;
    }
  }
  return found;
}

/** Node.js puts the code of its own errors into the header, as in `TypeError [ERR_X]: text`. */
function describeError(error: Error): string {
  try {
    const { code } = error as { code?: unknown };
    if (typeof code === 'string' && /^ERR_[A-Z0-9_]+$/.test(code))
      return `${error.name} [${code}]: ${error.message}`;
  } catch {
    // An unreadable property must not hide the error.
  }
  return Error.prototype.toString.call(error);
}

/** Rewrites the positions of `bundlePath` in every stack of this process. */
export function installSourceMappedStacks(bundlePath: string): void {
  const remembered = new Map<string, string | undefined>();

  const rememberSources = (positions: Map<string, Position>) => {
    let found: (string | undefined)[] = [];
    try {
      const map = JSON.parse(readFileSync(`${bundlePath}.map`, 'utf8')) as SourceMapFile;
      found = locateSources(map, [...positions.values()]);
    } catch {
      // Without the map a stack keeps the positions of the bundle.
    }
    if (remembered.size + positions.size > REMEMBERED_POSITIONS) remembered.clear();
    [...positions.keys()].forEach((key, index) => {
      const location = found[index];
      remembered.set(key, location && resolve(dirname(bundlePath), location));
    });
  };

  Error.prepareStackTrace = (error, frames) => {
    const lines = frames.map((frame) => `\n    at ${frame}`);
    try {
      const keys = frames.map((frame) =>
        frame.getFileName() === bundlePath
          ? `${bundlePath}:${frame.getLineNumber()}:${frame.getColumnNumber()}`
          : undefined
      );
      const unknown = new Map<string, Position>();
      frames.forEach((frame, index) => {
        const key = keys[index];
        if (key && !remembered.has(key)) {
          unknown.set(key, {
            line: frame.getLineNumber() ?? 0,
            column: frame.getColumnNumber() ?? 0,
          });
        }
      });
      if (unknown.size) rememberSources(unknown);
      keys.forEach((key, index) => {
        const location = key && remembered.get(key);
        if (key && location) lines[index] = lines[index].replace(key, () => location);
      });
    } catch {
      // A stack must never replace the error that it describes.
    }
    return `${describeError(error)}${lines.join('')}`;
  };
}
