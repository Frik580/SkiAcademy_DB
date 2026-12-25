import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { logger } from '../../shared/logger';
import {
  hasUiTranslations,
  isUiLanguage,
  loadUiTranslations,
  readInitialUiLanguage,
  resolveUiLanguage,
  subscribeUiTexts,
  translateUi,
  uiTextsRevision,
  UI_LANGUAGE_STORAGE_KEY,
  UI_LANGUAGES,
  type Language,
  type TranslationKey,
} from '../../lib/i18n/uiTranslations';

export type { Language, TranslationKey };
export { translations } from '../../lib/i18n/translations';
export { isUiLanguage, resolveUiLanguage, UI_LANGUAGES };
export * from '../../lib/i18n/courseDates';
export * from '../../lib/i18n/contentTranslation';
export * from '../../lib/i18n/bookingLabels';
export { useTranslatedBookings } from '../../lib/useTranslatedBookings';
export type {
  TranslatedBooking,
  UseTranslatedBookingsOptions,
} from '../../lib/useTranslatedBookings';

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: TranslationKey) => string;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Subscribe once at the provider so all localized surfaces rerender when texts change:
  // the remaining dictionary arrived, or an administrator edited the lesson levels.
  useSyncExternalStore(subscribeUiTexts, uiTextsRevision);
  const [language, setLanguageState] = useState<Language>(readInitialUiLanguage);
  // main.tsx loads the dictionary before the first render; other entries may not.
  const [ready, setReady] = useState(() => hasUiTranslations(language, 'home'));
  const requested = useRef(language);

  useEffect(() => {
    if (ready) return;
    let active = true;
    void loadUiTranslations(requested.current, 'all')
      .catch((error) => logger.error('Interface language could not be loaded:', error))
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [ready]);

  const setLanguage = (lang: Language) => {
    if (!isUiLanguage(lang)) return;
    requested.current = lang;
    const apply = () => {
      // The last choice wins when the switch is pressed again during the download.
      if (requested.current !== lang) return;
      setLanguageState(lang);
      try {
        localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, lang);
      } catch {
        // Blocked browser storage: the choice lasts until the page is closed.
      }
    };
    if (hasUiTranslations(lang, 'all')) {
      apply();
      return;
    }
    // The page keeps the current language until the other dictionary is here: no flash of keys.
    loadUiTranslations(lang, 'all').then(apply, (error) => {
      if (requested.current === lang) requested.current = language;
      logger.error('Interface language could not be loaded:', error);
    });
  };

  const t = (key: TranslationKey): string => translateUi(language, key);

  if (!ready) return null;

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
};
