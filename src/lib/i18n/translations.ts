import en from './locales/en';
import enHome from './locales/en.home';
import ru from './locales/ru';
import ruHome from './locales/ru.home';

/**
 * Every text in both languages. Interface code must use `uiTranslations.ts`, which loads only the
 * selected language; import this module only where a text is needed in both languages.
 */
export const translations = { en: { ...enHome, ...en }, ru: { ...ruHome, ...ru } } as const;

export { isUiLanguage, resolveUiLanguage, UI_LANGUAGES } from './uiTranslations';
export type { Language, TranslationKey } from './uiTranslations';
