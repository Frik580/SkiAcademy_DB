import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_HOME_CACHE_TTL_MS,
  clearPublicHomeCache,
  publicHomeCacheKey,
  readPublicHomeCache,
  writePublicHomeCache,
} from '../../src/features/public-home/publicHomeCache';
import { publicHome } from '../helpers/publicHomeFixtures';

const PROJECT = 'ski-school-staging';
const NOW = 1_800_000_000_000;

describe('public home cache', () => {
  beforeEach(() => localStorage.clear());

  it('compares equal fixtures even when a second passes between them', () => {
    const before = publicHome();
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000);
    try {
      expect(publicHome()).toEqual(before);
    } finally {
      later.mockRestore();
    }
  });

  it('returns the last validated snapshot within 24 hours', () => {
    writePublicHomeCache(PROJECT, publicHome(), NOW);
    expect(readPublicHomeCache(PROJECT, NOW + PUBLIC_HOME_CACHE_TTL_MS - 1)).toEqual(publicHome());
    expect(readPublicHomeCache(PROJECT, NOW + PUBLIC_HOME_CACHE_TTL_MS)).toBeUndefined();
    expect(localStorage.length).toBe(0);
  });

  it('never crosses Firebase projects or schema versions', () => {
    writePublicHomeCache(PROJECT, publicHome(), NOW);
    expect(readPublicHomeCache('ski-school-8f3ca', NOW)).toBeUndefined();
    localStorage.setItem(`carve:public-home:${PROJECT}:v0`, '{}');
    expect(readPublicHomeCache(PROJECT, NOW)).toBeDefined();
    expect(localStorage.getItem(`carve:public-home:${PROJECT}:v0`)).toBeNull();
    expect(publicHomeCacheKey(PROJECT)).toContain(':v1');
  });

  it.each([
    ['broken JSON', '{'],
    ['null', 'null'],
    ['no time', JSON.stringify({ home: publicHome() })],
    ['a future time', JSON.stringify({ savedAt: NOW + 60_000, home: publicHome() })],
    [
      'another schema',
      JSON.stringify({ savedAt: NOW, home: { ...publicHome(), schemaVersion: 2 } }),
    ],
    ['a private field', JSON.stringify({ savedAt: NOW, home: { ...publicHome(), audit: {} } })],
  ])('drops an entry with %s', (_name, raw) => {
    localStorage.setItem(publicHomeCacheKey(PROJECT), raw);
    expect(readPublicHomeCache(PROJECT, NOW)).toBeUndefined();
    expect(localStorage.getItem(publicHomeCacheKey(PROJECT))).toBeNull();
  });

  it('works when the storage is blocked', () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => writePublicHomeCache(PROJECT, publicHome(), NOW)).not.toThrow();
    blocked.mockRestore();
    clearPublicHomeCache(PROJECT);
    expect(readPublicHomeCache(PROJECT, NOW)).toBeUndefined();
  });
});
