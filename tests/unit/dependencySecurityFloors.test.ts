import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Transitive packages with known advisories. A lock-file regeneration or a merge conflict
// must not bring a vulnerable copy back, including a nested one.
const FLOORS = {
  // CA-SEC-08C: eight advisories, the last two are fixed in 0.8.3.
  'websocket-driver': '0.8.3',
  // CA-SEC-08D: three Windows cmd.exe injection advisories, the last one is fixed in 7.1.1.
  'cross-spawn': '7.1.1',
};

const compareVersions = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

describe.each(['package-lock.json', 'functions/package-lock.json'])('%s', (lockFile) => {
  const { packages } = JSON.parse(readFileSync(resolve(process.cwd(), lockFile), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };

  it.each(Object.entries(FLOORS))('keeps every %s copy at %s or newer', (name, floor) => {
    const outdated = Object.entries(packages)
      .filter(([path]) => path.endsWith(`node_modules/${name}`))
      .map(([path, { version }]) => ({ path, version: version ?? '0' }))
      .filter(({ version }) => compareVersions(version, floor) < 0);

    expect(outdated).toEqual([]);
  });
});
