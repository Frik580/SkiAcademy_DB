// @vitest-environment node
// CA-DEV-03: one line-ending policy for Windows and macOS, see .gitattributes.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';

/** `git ls-files --eol`: endings in Git, on disk, the attributes in force, and the path. */
const files = execFileSync('git', ['ls-files', '--eol'], { encoding: 'utf8', maxBuffer: 1 << 24 })
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [info, path] = line.split('\t');
    const [, inGit, attributes] = /^i\/(\S*)\s+w\/\S*\s+attr\/(.*?)\s*$/.exec(info!)!;
    return { path: path!, inGit: inGit!, attributes: attributes! };
  });

const attributesOf = (path: string) =>
  Object.fromEntries(
    execFileSync('git', ['check-attr', 'text', 'eol', 'merge', '--', path], { encoding: 'utf8' })
      .trim()
      .split(/\r?\n/)
      .map((line) => line.slice(path.length + 2).split(': '))
  );

describe('line endings', () => {
  it('keeps no CRLF in Git', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(
      files.filter(({ inGit }) => inGit === 'crlf' || inGit === 'mixed').map(({ path }) => path)
    ).toEqual([]);
  });

  it('protects every binary file from conversion', () => {
    const binary = files.filter(({ inGit }) => inGit === '-text');
    expect(binary.length).toBeGreaterThan(0);
    expect(
      binary.filter(({ attributes }) => !attributes.startsWith('-text')).map(({ path }) => path)
    ).toEqual([]);
  });

  it('checks text out with LF, and only cmd.exe scripts with CRLF', () => {
    expect(attributesOf('src/main.tsx')).toMatchObject({ text: 'auto', eol: 'lf' });
    expect(attributesOf('finish-feature.ps1')).toMatchObject({ text: 'auto', eol: 'lf' });
    expect(attributesOf('example.cmd')).toMatchObject({ text: 'set', eol: 'crlf' });
    expect(attributesOf('example.bat')).toMatchObject({ text: 'set', eol: 'crlf' });
  });

  it('keeps the Graphify merge driver', () => {
    expect(attributesOf('graphify-out/graph.json')).toMatchObject({ merge: 'graphify' });
  });
});
