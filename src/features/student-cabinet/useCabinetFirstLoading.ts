import { useEffect, useState } from 'react';

/** A server that answers too slowly must not keep the cabinet out of reach. */
export const CABINET_LOADING_LIMIT_MS = 15_000;

/**
 * True until everything that decides which tiles there are has answered or failed, at most
 * `CABINET_LOADING_LIMIT_MS`. Once the tiles are on the screen they stay: a later refresh or retry
 * does not hide them again.
 */
export function useCabinetFirstLoading(pending: boolean): boolean {
  const [shown, setShown] = useState(!pending);
  if (!pending && !shown) setShown(true);
  useEffect(() => {
    if (shown) return;
    const limit = setTimeout(() => setShown(true), CABINET_LOADING_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [shown]);
  return pending && !shown;
}
