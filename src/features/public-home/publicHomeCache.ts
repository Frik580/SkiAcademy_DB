import {
  PUBLIC_HOME_SCHEMA_VERSION,
  PublicHomeSchema,
  type PublicHome,
} from '@ski-academy/shared-domain';

/** Validated public data of the last server snapshot. Never a proof of price or seats. */
const PREFIX = 'carve:public-home:';
export const PUBLIC_HOME_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const publicHomeCacheKey = (projectId: string) =>
  `${PREFIX}${projectId}:v${PUBLIC_HOME_SCHEMA_VERSION}`;

export function clearPublicHomeCache(projectId: string): void {
  try {
    localStorage.removeItem(publicHomeCacheKey(projectId));
  } catch {
    // Storage can be blocked; the projection works without a cache.
  }
}

export function writePublicHomeCache(projectId: string, home: PublicHome, now = Date.now()): void {
  try {
    localStorage.setItem(publicHomeCacheKey(projectId), JSON.stringify({ savedAt: now, home }));
  } catch {
    // A full or blocked storage must not leave an older snapshot behind.
    clearPublicHomeCache(projectId);
  }
}

export function readPublicHomeCache(projectId: string, now = Date.now()): PublicHome | undefined {
  const key = publicHomeCacheKey(projectId);
  try {
    // Entries of other schema versions of this project can never be read again.
    for (const stored of Object.keys(localStorage)) {
      if (stored.startsWith(`${PREFIX}${projectId}:`) && stored !== key) {
        localStorage.removeItem(stored);
      }
    }
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    const entry = JSON.parse(raw) as { savedAt?: unknown; home?: unknown } | null;
    const age = now - Number(entry?.savedAt);
    const home = PublicHomeSchema.safeParse(entry?.home);
    if (age >= 0 && age < PUBLIC_HOME_CACHE_TTL_MS && home.success) return home.data;
  } catch {
    // Corrupt JSON is removed below.
  }
  clearPublicHomeCache(projectId);
  return undefined;
}
