import { useAchievementsSync } from '../features/profile/runtime';
import { useStoreSync } from './useStoreSync';

/** Mounts every subscription that needs the Firestore SDK. Loaded only by `StoreSyncHost`. */
export function StoreSync({
  publicHomeOwnsCatalogue,
}: {
  readonly publicHomeOwnsCatalogue: boolean;
}) {
  useStoreSync(publicHomeOwnsCatalogue);
  useAchievementsSync();
  return null;
}
