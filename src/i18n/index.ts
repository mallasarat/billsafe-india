import en from './en.json';

export type LocaleCode = 'en';

const dictionaries: Record<LocaleCode, typeof en> = {
  en,
};

let currentLocale: LocaleCode = 'en';

export function setLocale(locale: LocaleCode): void {
  currentLocale = locale;
}

export function getLocale(): LocaleCode {
  return currentLocale;
}

/**
 * Resolves a dot-separated i18n key from externalized JSON string files.
 * Kept lightweight from M0 so Hindi, Telugu, and Tamil packs can be added post-MVP.
 */
export function t(path: string): string {
  const dict = dictionaries[currentLocale] as Record<string, unknown>;
  const parts = path.split('.');
  let node: unknown = dict;
  for (const part of parts) {
    if (node && typeof node === 'object' && part in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[part];
    } else {
      return path;
    }
  }
  return typeof node === 'string' ? node : path;
}

export { en };
