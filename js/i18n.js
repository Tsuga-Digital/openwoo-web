const LANGUAGE_KEY = 'openwoo_language';

export const languages = Object.freeze({
  en: 'English',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  ar: 'العربية',
  ru: 'Русский',
  fr: 'Français',
  es: 'Español',
  ja: '日本語',
  vi: 'Tiếng Việt',
  ko: '한국어',
  bn: 'বাংলা',
  hi: 'हिन्दी',
  fa: 'فارسی',
  pt: 'Português',
  it: 'Italiano',
  uk: 'Українська',
  th: 'ไทย',
  de: 'Deutsch',
  id: 'Bahasa Indonesia',
  tr: 'Türkçe',
  sw: 'Kiswahili',
  nl: 'Nederlands',
  pl: 'Polski',
  ro: 'Română',
  cs: 'Čeština',
  sv: 'Svenska',
  da: 'Dansk',
  nb: 'Norsk bokmål',
  fi: 'Suomi',
  et: 'Eesti',
  lv: 'Latviešu',
  lt: 'Lietuvių',
  ms: 'Bahasa Melayu',
});

// Representative regions for compact display. Locale tags still select translations.
export const languageRegions = Object.freeze({
  en: 'US', 'zh-Hans': 'CN', 'zh-Hant': 'TW', ar: 'SA', ru: 'RU', fr: 'FR', es: 'ES',
  ja: 'JP', vi: 'VN', ko: 'KR', bn: 'BD', hi: 'IN', fa: 'IR', pt: 'PT', it: 'IT',
  uk: 'UA', th: 'TH', de: 'DE', id: 'ID', tr: 'TR', sw: 'TZ', nl: 'NL', pl: 'PL',
  ro: 'RO', cs: 'CZ', sv: 'SE', da: 'DK', nb: 'NO', fi: 'FI', et: 'EE', lv: 'LV',
  lt: 'LT', ms: 'MY',
});

const rightToLeft = new Set(['ar', 'fa']);
const catalogs = new Map();
let currentLanguage = 'en';
let currentLocale = 'en';

function matchLanguage(preference) {
  try {
    const locale = new Intl.Locale(String(preference).replaceAll('_', '-'));
    if (locale.language === 'no') return { language: 'nb', regional: locale.baseName.replace(/^no\b/, 'nb') };
    const language = locale.language === 'zh' ? 'zh-' + locale.maximize().script : locale.language;
    if (Object.hasOwn(languages, language)) return { language, regional: locale.baseName };
  } catch {
    // An invalid locale can be followed by a usable browser preference.
  }
  return null;
}

export function selectLanguage(preferences) {
  return preferences.map(matchLanguage).find(Boolean)?.language ?? 'en';
}

export function languageDirection(language) {
  return rightToLeft.has(language) ? 'rtl' : 'ltr';
}

export function preferredLanguage() {
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (Object.hasOwn(languages, saved)) return saved;
  } catch {
    // Browser privacy settings can disable persistent preferences.
  }
  return '';
}

async function loadCatalog(language) {
  if (catalogs.has(language)) return;
  const response = await fetch(new URL(`./locales/${language}.json`, import.meta.url));
  if (!response.ok) throw new Error('Locale catalog not available');
  catalogs.set(language, await response.json());
}

export async function setLanguage(preference) {
  const device = navigator.languages?.length ? navigator.languages : [navigator.language ?? 'en'];
  const selected = Object.hasOwn(languages, preference) ? preference : selectLanguage(device);
  await loadCatalog('en');
  try {
    await loadCatalog(selected);
    currentLanguage = selected;
    currentLocale = device.map(matchLanguage).find((entry) => entry?.language === selected)?.regional ?? selected;
  } catch {
    currentLanguage = 'en';
    currentLocale = 'en';
  }
  try {
    if (preference && selected === currentLanguage) localStorage.setItem(LANGUAGE_KEY, selected);
    else localStorage.removeItem(LANGUAGE_KEY);
  } catch {
    // Selection remains available during this visit.
  }
  return currentLanguage;
}

export function locale() {
  return currentLocale;
}

export function interpolate(message, variables = {}) {
  return message.replace(/\{([a-zA-Z]+)\}/g, (token, name) => Object.hasOwn(variables, name) ? variables[name] : token);
}

export function t(key, variables) {
  return interpolate(catalogs.get(currentLanguage)?.[key] ?? catalogs.get('en')?.[key] ?? '', variables);
}

export function translateDocument(root = document) {
  const html = root.documentElement;
  html.lang = currentLanguage;
  html.dir = languageDirection(currentLanguage);
  for (const element of root.querySelectorAll('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n);
  }
  for (const [attribute, marker] of [['placeholder', 'data-i18n-placeholder'], ['aria-label', 'data-i18n-label']]) {
    for (const element of root.querySelectorAll(`[${marker}]`)) {
      element.setAttribute(attribute, t(element.getAttribute(marker)));
    }
  }
}

export function messageFor(error, fallback = 'requestError') {
  if (error?.messageKey) return t(error.messageKey);
  const code = {
    openwoo_invalid_tracking: 'missingTracking',
    openwoo_https_required: 'httpsRequired',
    openwoo_rate_limited: 'rateLimited',
  }[error?.code];
  const status = { 401: 'invalidCredentials', 403: 'forbidden', 404: 'notFound', 429: 'rateLimited' }[error?.status];
  return t(typeof code === 'string' ? code : status ?? fallback);
}
