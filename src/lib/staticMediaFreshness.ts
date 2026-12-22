/**
 * Prepared copies must not outlive their source. A file in the carve bucket can be replaced
 * under the same URL, so every used copy is verified once per page load. When the source is
 * newer than the copy, the application uses the source itself, with a version in the URL that
 * also bypasses the browser cache and `/api/img`. No release is needed.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { probeLastModified } from './staticMediaProbe';
import { staticSourceModified } from './staticMedia';

const STORAGE_KEY = 'carve_replaced_media';
const VERIFY_DELAY_MS = 1500;

const readStored = (): Record<string, number> => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!stored || typeof stored !== 'object') return {};
    return Object.fromEntries(
      Object.entries(stored).filter(
        ([url, modified]) =>
          // A later release may already contain the replacement.
          typeof modified === 'number' && modified > (staticSourceModified(url) ?? Infinity)
      )
    );
  } catch {
    return {};
  }
};

let replaced = readStored();
const verified = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getReplaced = () => replaced;

async function verify(url: string): Promise<void> {
  const prepared = staticSourceModified(url);
  if (prepared === undefined || verified.has(url)) return;
  verified.add(url);
  const modified = await probeLastModified(url);
  if (modified === undefined || modified <= prepared || replaced[url] === modified) return;
  replaced = { ...replaced, [url]: modified };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(replaced));
  } catch {
    // Without storage the next visit verifies the source again.
  }
  listeners.forEach((listener) => listener());
}

/**
 * Returns a resolver from a configured URL to the one to show: the same URL, or a versioned URL
 * of the source when it was replaced. Verification waits so that it never delays the first view.
 */
export function useCurrentMedia(urls: readonly (string | undefined)[]): (url: string) => string {
  const state = useSyncExternalStore(subscribe, getReplaced);
  const key = urls.filter(Boolean).join('\n');
  useEffect(() => {
    if (!key) return;
    const id = window.setTimeout(() => key.split('\n').forEach(verify), VERIFY_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [key]);
  return useCallback(
    (url) => (Object.hasOwn(state, url) ? `${url}?v=${state[url]}` : url),
    [state]
  );
}
