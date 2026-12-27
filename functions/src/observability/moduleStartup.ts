/**
 * Keep this module free of imports. The entry point calls it at the top level, so its whole
 * import closure is part of the release fingerprint of every Function.
 */
let loadedAt: number | undefined;

/** Called at the end of the entry point: time from process start to all modules loaded. */
export function markModulesLoaded(): void {
  loadedAt ??= performance.now();
}

export function modulesLoadedAt(): number | undefined {
  return loadedAt;
}
