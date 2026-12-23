/** One picture that never answers would hold the `load` event forever. */
const MAX_LOAD_WAIT_MS = 8_000;

/** Runs work the first screen does not need: after `load`, in idle time, at most `timeout` later. */
export function whenPageIsQuiet(run: () => void, timeout = 2_500): () => void {
  let cancelIdle: (() => void) | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const stopWaiting = () => {
    window.removeEventListener('load', onLoad);
    clearTimeout(limit);
  };
  const onLoad = () => {
    stopWaiting();
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(run, { timeout });
      cancelIdle = () => window.cancelIdleCallback(id);
    } else {
      const id = globalThis.setTimeout(run, 200);
      cancelIdle = () => globalThis.clearTimeout(id);
    }
  };
  if (document.readyState === 'complete') onLoad();
  else {
    window.addEventListener('load', onLoad);
    limit = setTimeout(onLoad, MAX_LOAD_WAIT_MS);
  }
  return () => {
    stopWaiting();
    cancelIdle?.();
  };
}
