import { useEffect, useState } from 'react';
import { hasUiTranslations, loadUiTranslations } from '../../lib/i18n/uiTranslations';
import { useLanguage } from './LanguageContext';

/** True when the texts of lazily loaded screens and dialogs are here; starts their download. */
export const useAllTexts = (): { ready: boolean; error: unknown } => {
  const { language } = useLanguage();
  const [error, setError] = useState<unknown>();
  const ready = hasUiTranslations(language, 'all');
  useEffect(() => {
    if (ready) return;
    let active = true;
    // The provider repaints when the texts arrive.
    loadUiTranslations(language, 'all').catch((cause) => {
      if (active) setError(cause);
    });
    return () => {
      active = false;
    };
  }, [language, ready]);
  return { ready, error };
};
