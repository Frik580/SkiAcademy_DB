import { prefetchPublicDocument } from '../infrastructure/firebase';
import { hadSession } from '../features/auth';
import { isPublicHomeEnabled } from '../features/public-home';
import { RESORT_CONFIG_PATH, readCachedResortConfig } from '../features/settings';
import { loadUiTranslations, readInitialUiLanguage } from '../lib/i18n/uiTranslations';
import { loadStoreSync } from '../store/StoreSyncHost';
import { PUBLIC_HOME_PATH } from '@ski-academy/shared-domain';

/** A guess from the address and the last visit; it only decides what is downloaded first. */
const isGuestHome = () => window.location.pathname === '/' && !hadSession();

/** Starts every request of the first screen at once instead of one after another. */
export function startFirstRequests(): void {
  if (!readCachedResortConfig()) prefetchPublicDocument(RESORT_CONFIG_PATH);
  if (isGuestHome() && isPublicHomeEnabled()) prefetchPublicDocument(PUBLIC_HOME_PATH);
  // `StoreSyncHost` reports a failure and offers the retry.
  if (!isGuestHome()) void loadStoreSync().catch(() => undefined);
}

/** The page is painted in one language only, so the texts must be there before the first render. */
export async function loadFirstLanguage(): Promise<void> {
  const language = readInitialUiLanguage();
  // Everything outside the guest home page needs the texts of the cabinets at once.
  const scope = isGuestHome() ? 'home' : 'all';
  try {
    await loadUiTranslations(language, scope);
  } catch (error) {
    if (language === 'en') throw error;
    await loadUiTranslations('en', scope);
  }
}

/** Plain HTML, because neither the texts nor React are available. */
export function showStartFailure(root: HTMLElement): void {
  const message = document.createElement('p');
  message.textContent =
    'Не удалось загрузить страницу. Проверьте соединение. / The page could not be loaded. Check your connection.';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Повторить / Retry';
  retry.className = 'btn-secondary mt-4 px-3 py-2';
  retry.addEventListener('click', () => window.location.reload());
  const alert = document.createElement('div');
  alert.setAttribute('role', 'alert');
  alert.className = 'ui-empty-state py-16 text-center';
  alert.append(message, retry);
  root.replaceChildren(alert);
}
