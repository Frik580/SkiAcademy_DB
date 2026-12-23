import type { ResortConfig } from '../../types';

/** World-readable document, see `firestore.rules`. */
export const RESORT_CONFIG_PATH = 'resort_data/config';
const RESORT_CONFIG_STORAGE_KEY = 'alpine_glide_resort_config';

/** Last known Firestore resort config — avoids painting DEFAULT hero before the first snapshot. */
export function readCachedResortConfig(): ResortConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(RESORT_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResortConfig>;
    if (typeof parsed?.latitude !== 'number' || typeof parsed?.longitude !== 'number') {
      return null;
    }
    return parsed as ResortConfig;
  } catch {
    return null;
  }
}

export function writeCachedResortConfig(config: ResortConfig): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(RESORT_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore quota / private mode
  }
}
