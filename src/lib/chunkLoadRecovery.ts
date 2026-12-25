const RELOAD_GUARD_KEY = 'chunk-load-reload-at';
const RELOADED_BUILDS_KEY = 'chunk-load-reloaded-builds';
const RELOAD_COOLDOWN_MS = 10_000;
const REFRESH_TIMEOUT_MS = 3_000;

export function isChunkLoadError(error: Error | null | undefined): boolean {
  if (!error) return false;

  const message = error.message.toLowerCase();

  return (
    message.includes('failed to fetch dynamically imported module') ||
    message.includes('importing a module script failed') ||
    message.includes('error loading dynamically imported module') ||
    message.includes('unable to preload css') ||
    message.includes('loading chunk') ||
    message.includes('loading css chunk') ||
    error.name === 'ChunkLoadError'
  );
}

/** The entry file name carries the content hash, so it identifies the release of this page. */
function currentBuild(): string {
  return document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
}

/** Undefined when the browser blocks storage: without a memory there is no protection from a loop. */
function readReloadedBuilds(): string[] | undefined {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(RELOADED_BUILDS_KEY) ?? '[]');
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return undefined;
  }
}

/**
 * True when the server answers. A missing file is answered with a page, which the browser may have
 * stored under the file's name, so the failed file itself is requested again past the cache.
 */
async function serverAnswers(error: Error | undefined): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  try {
    await fetch(failedFileUrl(error) ?? '/', { cache: 'reload', signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function failedFileUrl(error: Error | undefined): string | undefined {
  const url = /https?:\/\/\S+?\.(?:js|css)/.exec(error?.message ?? '')?.[0];
  return url && new URL(url).origin === window.location.origin ? url : undefined;
}

/** One reload per release: if the same release comes back, the file is broken, not outdated. */
function claimReload(): boolean {
  const build = currentBuild();
  const reloaded = readReloadedBuilds();
  if (!reloaded) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY));
    const now = Date.now();
    if (last && now - last < RELOAD_COOLDOWN_MS) return false;
    if (build && reloaded.includes(build)) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
    if (build)
      sessionStorage.setItem(RELOADED_BUILDS_KEY, JSON.stringify([...reloaded.slice(-9), build]));
    return true;
  } catch {
    return false;
  }
}

let recovering = false;

/**
 * Moves a tab that was opened before a release to the current one. Without a connection a reload
 * would replace a working page with an error page, so the page stays and offers the retry.
 */
export async function reloadForStaleChunk(error?: Error): Promise<void> {
  if (recovering || navigator.onLine === false) return;
  recovering = true;
  try {
    if ((await serverAnswers(error)) && claimReload()) window.location.reload();
  } finally {
    recovering = false;
  }
}

export function registerChunkLoadRecovery(): void {
  // Not prevented: the error reaches the caller, which shows the retry if no reload follows.
  window.addEventListener('vite:preloadError', (event) => void reloadForStaleChunk(event.payload));
}
