import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../src/lib/i18n/locales/en';
import enHome from '../../src/lib/i18n/locales/en.home';
import ru from '../../src/lib/i18n/locales/ru';
import ruHome from '../../src/lib/i18n/locales/ru.home';

const load = () => import('../../src/lib/i18n/uiTranslations');

describe('interface dictionaries', () => {
  it('keep each text in one part, and never empty except the English day-off prefix', () => {
    expect(Object.keys(enHome).filter((key) => key in en)).toEqual([]);
    for (const dictionary of [en, enHome, ru, ruHome]) {
      const empty = Object.entries(dictionary).filter(([, text]) => !text.trim());
      expect(empty.map(([key]) => key).filter((key) => key !== 'dayOffSetDescPrefix')).toEqual([]);
    }
  });
});

describe('interface texts on demand', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('../../src/lib/i18n/locales/ru');
  });

  it('starts with the texts of the public home and only in the chosen language', async () => {
    const ui = await load();
    await ui.loadUiTranslations('ru', 'home');
    expect(ui.hasUiTranslations('ru', 'home')).toBe(true);
    expect(ui.hasUiTranslations('ru', 'all')).toBe(false);
    expect(ui.hasUiTranslations('en', 'home')).toBe(false);
    const key = Object.keys(ruHome)[0] as keyof typeof ruHome;
    expect(ui.translateUi('ru', key)).toBe(ruHome[key]);
  });

  it('shows neither a key nor another language while a text is on its way, then repaints', async () => {
    const ui = await load();
    await ui.loadUiTranslations('ru', 'home');
    const repaint = vi.fn();
    ui.subscribeUiTexts(repaint);
    const key = Object.keys(ru)[0] as keyof typeof ru;
    expect(ui.translateUi('ru', key)).toBe('');
    await ui.loadUiTranslations('ru', 'all');
    expect(repaint).toHaveBeenCalled();
    expect(ui.translateUi('ru', key)).toBe(ru[key]);
  });

  it('shares one request and tries again after a failure', async () => {
    vi.doMock('../../src/lib/i18n/locales/ru', () => {
      throw new Error('network');
    });
    const ui = await load();
    const first = ui.loadUiTranslations('ru', 'all');
    expect(ui.loadUiTranslations('ru', 'all')).toBe(first);
    await expect(first).rejects.toThrow();
    expect(ui.hasUiTranslations('ru', 'all')).toBe(false);
    const second = ui.loadUiTranslations('ru', 'all');
    expect(second).not.toBe(first);
    await expect(second).rejects.toThrow();
  });
});
