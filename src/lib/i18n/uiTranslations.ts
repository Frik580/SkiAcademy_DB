import type en from './locales/en';
import type enHome from './locales/en.home';

/** Supported UI locales — the app only exposes English and Russian. */
export const UI_LANGUAGES = ['en', 'ru'] as const;

export type Language = (typeof UI_LANGUAGES)[number];
export type TranslationKey = keyof typeof enHome | keyof typeof en;
export type UiDictionary = Readonly<Record<TranslationKey, string>>;

export function isUiLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'ru';
}

/** Resolve persisted or browser locale to a supported UI language. */
export function resolveUiLanguage(saved?: string | null): Language {
  if (isUiLanguage(saved)) return saved;
  const browserLang = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : '';
  return browserLang.startsWith('ru') ? 'ru' : 'en';
}

export const UI_LANGUAGE_STORAGE_KEY = 'alpine_glide_lang';

/** The language to start with. Blocked browser storage must not stop the application. */
export function readInitialUiLanguage(): Language {
  try {
    return resolveUiLanguage(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY));
  } catch {
    return resolveUiLanguage();
  }
}

/**
 * `home` holds the texts of the public home page and is enough for the first paint of a guest.
 * `all` adds the cabinets, forms and dialogs; lazily loaded screens wait for it.
 */
export type UiTextScope = 'home' | 'all';
type PartialDictionary = Partial<UiDictionary>;

const homeLoaders: Record<Language, () => Promise<{ default: PartialDictionary }>> = {
  en: () => import('./locales/en.home'),
  ru: () => import('./locales/ru.home'),
};
const restLoaders: Record<Language, () => Promise<{ default: PartialDictionary }>> = {
  en: () => import('./locales/en'),
  ru: () => import('./locales/ru'),
};
const dictionaries: Partial<Record<Language, PartialDictionary>> = {};
const loaded = new Set<string>();
const pending = new Map<string, Promise<void>>();

const listeners = new Set<() => void>();
let revision = 0;
export const uiTextsRevision = (): number => revision;
export function subscribeUiTexts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Repaints localized surfaces after new texts arrived or a text catalogue was edited. */
export function notifyUiTextsChanged(): void {
  revision += 1;
  listeners.forEach((listener) => listener());
}

export function registerUiTranslations(
  language: Language,
  scope: UiTextScope,
  dictionary: PartialDictionary
): void {
  dictionaries[language] = { ...dictionaries[language], ...dictionary };
  loaded.add(`${language}:home`);
  if (scope === 'all') loaded.add(`${language}:all`);
  notifyUiTextsChanged();
}

export const hasUiTranslations = (language: Language, scope: UiTextScope): boolean =>
  loaded.has(`${language}:${scope}`);

/** Loads the texts once. A failed attempt is not remembered, so the next call tries again. */
export function loadUiTranslations(language: Language, scope: UiTextScope): Promise<void> {
  if (hasUiTranslations(language, scope)) return Promise.resolve();
  const id = `${language}:${scope}`;
  const current = pending.get(id);
  if (current) return current;
  const parts = [
    ...(hasUiTranslations(language, 'home') ? [] : [homeLoaders[language]()]),
    ...(scope === 'all' ? [restLoaders[language]()] : []),
  ];
  const request = Promise.all(parts)
    .then((modules) =>
      registerUiTranslations(
        language,
        scope,
        Object.assign({}, ...modules.map((module) => module.default)) as PartialDictionary
      )
    )
    .finally(() => pending.delete(id));
  pending.set(id, request);
  return request;
}

/**
 * A text in the interface language. Both languages have the same non-empty keys (checked by tests),
 * so English is only a fallback when it happens to be loaded, then the key itself. A text that is
 * still on its way stays empty: the provider repaints when it arrives.
 */
export function translateUi(language: Language, key: TranslationKey): string {
  const text = dictionaries[language]?.[key] || dictionaries.en?.[key];
  if (text) return text;
  return loaded.has(`${language}:home`) && !loaded.has(`${language}:all`) ? '' : String(key);
}
