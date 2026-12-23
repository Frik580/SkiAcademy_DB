import { translations, type Language, type TranslationKey } from '../../lib/i18n/translations';

export interface BilingualNotificationContent {
  titleEn: string;
  titleRu: string;
  messageEn: string;
  messageRu: string;
}

export function translateKey(key: TranslationKey, language: Language): string {
  return translations[language][key] || translations.en[key] || String(key);
}

/** Stored notifications carry both languages, so this module loads both dictionaries. */
export function buildNotification(
  titleKey: TranslationKey,
  messageBuilder: (language: Language) => string
): BilingualNotificationContent {
  return {
    titleEn: translateKey(titleKey, 'en'),
    titleRu: translateKey(titleKey, 'ru'),
    messageEn: messageBuilder('en'),
    messageRu: messageBuilder('ru'),
  };
}
