import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import './helpers/firestoreNetworkGuard';
import { registerUiTranslations } from '../src/lib/i18n/uiTranslations';
import { translations } from '../src/lib/i18n/translations';

// The application loads one dictionary before rendering; tests render components directly.
registerUiTranslations('en', 'all', translations.en);
registerUiTranslations('ru', 'all', translations.ru);

// Unit tests never ask the real bucket whether a prepared image is still current.
vi.mock('../src/lib/staticMediaProbe', () => ({ probeLastModified: vi.fn(async () => undefined) }));

vi.mock('../src/app/providers/CurrencyContext', () => ({
  useCurrency: () => ({
    currency: 'KZT' as const,
    formatPrice: (amountKzt: number) => `${amountKzt.toLocaleString('ru-RU')} ₸`,
    formatPriceRaw: (amountKzt: number) => ({
      amount: amountKzt,
      symbol: '₸',
      code: 'KZT' as const,
      formatted: `${amountKzt.toLocaleString('ru-RU')} ₸`,
    }),
    convertPrice: (amountKzt: number) => amountKzt,
  }),
  CurrencyProvider: ({ children }: { children: ReactNode }) => children,
}));

if (typeof window !== 'undefined') {
  window.scrollTo = () => {};
}
