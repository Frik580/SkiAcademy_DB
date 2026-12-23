/** `main.tsx` has the texts before the first render; a fixture page starts without it. */
import { registerUiTranslations } from '../../src/lib/i18n/uiTranslations';
import { translations } from '../../src/lib/i18n/translations';

registerUiTranslations('en', 'all', translations.en);
registerUiTranslations('ru', 'all', translations.ru);
