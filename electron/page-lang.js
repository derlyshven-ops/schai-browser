'use strict';

/** Language names in the prepositional case: «на английском». */
const LANG_NAMES = {
  en: 'английском',
  de: 'немецком',
  fr: 'французском',
  es: 'испанском',
  it: 'итальянском',
  pt: 'португальском',
  nl: 'нидерландском',
  pl: 'польском',
  cs: 'чешском',
  sk: 'словацком',
  uk: 'украинском',
  be: 'белорусском',
  kk: 'казахском',
  tr: 'турецком',
  ar: 'арабском',
  he: 'иврите',
  fa: 'персидском',
  hi: 'хинди',
  ja: 'японском',
  ko: 'корейском',
  zh: 'китайском',
  vi: 'вьетнамском',
  th: 'тайском',
  id: 'индонезийском',
  sv: 'шведском',
  fi: 'финском',
  no: 'норвежском',
  da: 'датском',
  hu: 'венгерском',
  ro: 'румынском',
  bg: 'болгарском',
  el: 'греческом',
  sr: 'сербском',
  hr: 'хорватском',
  sl: 'словенском',
  et: 'эстонском',
  lv: 'латышском',
  lt: 'литовском',
};

const RU_FAMILY = new Set(['ru', 'rus']);

function normalizeLang(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace('_', '-');
  if (!s) return '';
  const primary = s.split('-')[0];
  if (primary === 'iw') return 'he';
  if (primary === 'in') return 'id';
  if (primary === 'nb' || primary === 'nn') return 'no';
  if (primary === 'cmn' || primary === 'zh') return 'zh';
  return primary;
}

function langName(code) {
  const id = normalizeLang(code);
  return LANG_NAMES[id] || (id ? id : '');
}

function isRussian(code) {
  return RU_FAMILY.has(normalizeLang(code));
}

function charsetHint(charset) {
  const c = String(charset || '').toLowerCase();
  if (!c) return '';
  if (/1251|koi8|iso-8859-5|cyrillic/.test(c)) return 'ru';
  if (/shift_jis|euc-jp|iso-2022-jp/.test(c)) return 'ja';
  if (/euc-kr|949/.test(c)) return 'ko';
  if (/gbk|gb2312|gb18030|big5|hz-gb/.test(c)) return 'zh';
  if (/1256|iso-8859-6/.test(c)) return 'ar';
  if (/1255|iso-8859-8/.test(c)) return 'he';
  return '';
}

const EN_FUNCTION_WORDS = new Set([
  'the',
  'and',
  'of',
  'to',
  'in',
  'is',
  'that',
  'for',
  'it',
  'as',
  'with',
  'was',
  'on',
  'are',
  'this',
  'be',
  'by',
  'from',
  'or',
  'an',
  'have',
  'has',
  'not',
  'but',
  'they',
  'you',
  'we',
  'can',
  'will',
  'would',
  'their',
  'been',
  'more',
  'also',
  'which',
  'than',
  'into',
  'about',
  'when',
  'after',
  'first',
  'other',
  'its',
  'there',
  'these',
  'most',
  'such',
  'one',
  'all',
  'were',
  'had',
  'his',
  'her',
  'who',
  'what',
  'how',
]);

/** Enough letters that a cookie banner / «English» widget cannot flip the page. */
const MIN_CONTENT_LETTERS = 80;

/** Visible Russian login / chrome — do not treat the page as foreign English. */
const RU_UI_LABELS =
  /логин|пароль|войти|вход\b|регистрац|забыл(и|а)? парол|электронн(ая|ую) почт|имя пользовател/i;

const STREAMLIT_SHELL =
  /streamlit|stapp|stheader|sttoolbar|stdecoration|stform|you need to enable javascript to run this app/i;

function analyzeSample(sample) {
  const text = String(sample || '').slice(0, 6000);
  let cyr = 0;
  let lat = 0;
  let cjk = 0;
  let arab = 0;
  let hangul = 0;
  let kana = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 0x0400 && code <= 0x04ff) cyr += 1;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 0xc0 && code <= 0x24f)) {
      lat += 1;
    } else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
    else if (code >= 0x0600 && code <= 0x06ff) arab += 1;
    else if (code >= 0xac00 && code <= 0xd7af) hangul += 1;
    else if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) kana += 1;
  }
  const letters = cyr + lat + cjk + arab + hangul + kana;
  const words = text.toLowerCase().match(/[a-z']{2,}/g) || [];
  let enHits = 0;
  for (const w of words) {
    if (EN_FUNCTION_WORDS.has(w)) enHits += 1;
  }
  return {
    cyr,
    lat,
    cjk,
    arab,
    hangul,
    kana,
    letters,
    enHits,
    latinShare: letters ? lat / letters : 0,
    cyrShare: letters ? cyr / letters : 0,
  };
}

function languageFromContent(analysis) {
  const a = analysis;
  if (!a || a.letters < MIN_CONTENT_LETTERS) return '';
  if (a.hangul / a.letters >= 0.2) return 'ko';
  if (a.kana / a.letters >= 0.12 || (a.cjk / a.letters >= 0.25 && a.kana > 3)) return 'ja';
  if (a.cjk / a.letters >= 0.25) return 'zh';
  if (a.arab / a.letters >= 0.25) return 'ar';
  // Majority Cyrillic = Russian page even if a widget is in English.
  if (a.cyrShare >= 0.5) return 'ru';
  // Majority Latin / enough English function words = foreign (usually English).
  if (a.latinShare > 0.5 || (a.latinShare >= 0.4 && a.enHits >= 8)) return 'en';
  return '';
}

function scriptHint(sample) {
  const a = analyzeSample(sample);
  if (a.letters < 12) return '';
  return languageFromContent(a) || (a.latinShare >= 0.45 && a.letters >= 12 ? 'en' : '');
}

function packLang(code, source) {
  const lang = normalizeLang(code);
  if (!lang) return { lang: '', name: '', source: source || '', foreign: false };
  return { lang, name: langName(lang), source, foreign: !isRussian(lang) };
}

function hasRussianUiLabels(sample) {
  return RU_UI_LABELS.test(String(sample || ''));
}

function looksLikeStreamlitShell(signals = {}) {
  if (signals.streamlit) return true;
  const title = String(signals.title || '');
  const sample = String(signals.sample || '');
  if (/^streamlit$/i.test(title.trim())) return true;
  return STREAMLIT_SHELL.test(`${title}\n${sample}`);
}

function looksLikeLoginUi(signals = {}) {
  if (hasRussianUiLabels(signals.sample)) return true;
  if (signals.hasLoginForm && signals.hasUsernameField) return true;
  return false;
}

function markupLanguage(signals = {}) {
  const fromHtml = normalizeLang(signals.htmlLang);
  if (fromHtml) return { lang: fromHtml, source: 'html' };
  const fromMeta = normalizeLang(signals.metaLang);
  if (fromMeta) return { lang: fromMeta, source: 'meta' };
  return { lang: '', source: '' };
}

/**
 * Hint if either html/http-equiv lang is non-RU or sampled article text is
 * non-RU. Empty cookie-wall samples must not hide lang=en. A Russian page
 * with a tiny English widget stays Russian (content majority).
 * @param {{ htmlLang?: string, metaLang?: string, charset?: string, sample?: string }} signals
 */
function detectPageLanguage(signals = {}) {
  const analysis = analyzeSample(signals.sample);
  const contentCode = languageFromContent(analysis);
  const markup = markupLanguage(signals);
  const contentForeign = !!(contentCode && !isRussian(contentCode));
  const markupForeign = !!(markup.lang && !isRussian(markup.lang));
  const loginUi = looksLikeLoginUi(signals);
  const streamlit = looksLikeStreamlitShell(signals);
  const ruUi = hasRussianUiLabels(signals.sample);

  // Streamlit / mixed RU login: Latin widget chrome + html lang=en must not
  // look like a foreign article. Login forms never get a translate hint.
  if (ruUi || (loginUi && !contentForeign)) {
    return packLang('ru', ruUi ? 'ui' : 'login');
  }
  if (streamlit && (analysis.cyr > 0 || analysis.letters < MIN_CONTENT_LETTERS)) {
    return packLang(analysis.cyr > 0 ? 'ru' : '', analysis.cyr > 0 ? 'ui' : 'shell');
  }

  if (contentForeign) return packLang(contentCode, 'content');
  if (markupForeign) return packLang(markup.lang, markup.source);
  if (contentCode) return packLang(contentCode, 'content');
  if (markup.lang) return packLang(markup.lang, markup.source);

  const fromCharset = charsetHint(signals.charset);
  if (fromCharset) return packLang(fromCharset, 'charset');

  const fromScript = scriptHint(signals.sample);
  if (fromScript) return packLang(fromScript, 'script');

  return packLang('', '');
}

/** Hosts that are always a foreign (usually English) article — do not wait for preload. */
const FOREIGN_NEWS_HOSTS = [
  'dailymail.co.uk',
  'dailymail.com',
  'bbc.com',
  'bbc.co.uk',
  'cnn.com',
  'nytimes.com',
  'theguardian.com',
  'washingtonpost.com',
  'reuters.com',
  'independent.co.uk',
  'telegraph.co.uk',
  'ft.com',
  'bloomberg.com',
  'wsj.com',
  'apnews.com',
  'npr.org',
  'time.com',
  'forbes.com',
  'wired.com',
  'theverge.com',
  'techcrunch.com',
  'medium.com',
  'substack.com',
  'wikipedia.org',
  'homeenglish.ru',
];

/** Russian Streamlit apps — never offer page translate. */
const NEVER_TRANSLATE_HOSTS = ['schai.store'];

function hostOfPageUrl(pageUrl) {
  try {
    return new URL(String(pageUrl || '')).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function isNeverTranslateHost(pageUrl) {
  const host = hostOfPageUrl(pageUrl);
  if (!host) return false;
  return NEVER_TRANSLATE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

/**
 * Persist key for «не предлагать перевод»: eTLD+1 host, never a path.
 * Accepts a full URL, origin, or hostname.
 */
function translateSiteKey(urlOrHost) {
  const raw = String(urlOrHost || '').trim();
  if (!raw) return '';
  let host = '';
  if (/^https?:\/\//i.test(raw)) {
    try {
      host = new URL(raw).hostname;
    } catch {
      return '';
    }
  } else {
    host = raw.split('/')[0].split(':')[0];
  }
  host = host.replace(/^www\./i, '').toLowerCase();
  if (!host) return '';
  const ipv4 = host.split('.');
  if (ipv4.every((p) => /^\d{1,3}$/.test(p))) {
    return ipv4.length === 4 ? host : '';
  }
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) return host;
  const last2 = parts.slice(-2).join('.');
  const multi = new Set([
    'co.uk',
    'org.uk',
    'ac.uk',
    'com.au',
    'com.br',
    'com.tr',
    'com.ua',
    'co.jp',
    'co.nz',
  ]);
  if (multi.has(last2) && parts.length >= 3) return parts.slice(-3).join('.');
  return last2;
}

function listHasTranslateDismiss(list, urlOrHost) {
  const key = translateSiteKey(urlOrHost);
  if (!key) return false;
  return (list || []).some((raw) => {
    const h = translateSiteKey(raw);
    if (!h) return false;
    return key === h || key.endsWith(`.${h}`) || h.endsWith(`.${key}`);
  });
}

function addTranslateDismiss(list, urlOrHost) {
  const key = translateSiteKey(urlOrHost);
  const next = [...new Set((list || []).map(translateSiteKey).filter(Boolean))];
  if (key && !next.includes(key)) next.push(key);
  return { key, list: next };
}

function hintFromUrl(pageUrl) {
  try {
    const host = hostOfPageUrl(pageUrl);
    if (!host) return packLang('', '');
    if (isNeverTranslateHost(pageUrl)) return packLang('', 'local');
    if (FOREIGN_NEWS_HOSTS.some((h) => host === h || host.endsWith('.' + h))) {
      if (host.endsWith('wikipedia.org') && /(^|\.)ru\./.test(host)) return packLang('ru', 'host');
      return packLang('en', 'host');
    }
  } catch {
    /* ignore */
  }
  return packLang('', '');
}

function translateSelectedUrl(text, engineId) {
  const q = String(text || '').trim().slice(0, 4000);
  if (!q) return '';
  const encoded = encodeURIComponent(q);
  if (engineId === 'google') {
    return `https://translate.google.com/?sl=auto&tl=ru&text=${encoded}&op=translate`;
  }
  return `https://translate.yandex.ru/?source_lang=auto&target_lang=ru&text=${encoded}`;
}

function collectPageLangSignalsSource() {
  return `(() => {
    const htmlLang = document.documentElement && (document.documentElement.lang || document.documentElement.getAttribute('lang')) || '';
    let metaLang = '';
    try {
      const metas = document.querySelectorAll('meta');
      for (const el of metas) {
        const http = String(el.getAttribute('http-equiv') || '').trim().toLowerCase();
        const name = String(el.getAttribute('name') || '').trim().toLowerCase();
        const prop = String(el.getAttribute('property') || '').trim().toLowerCase();
        if (http === 'content-language' || name === 'language' || name === 'content-language' || prop === 'og:locale') {
          const value = String(el.getAttribute('content') || el.content || '').trim();
          if (value) { metaLang = value; break; }
        }
      }
    } catch (_) {}
    let sample = '';
    try {
      const title = String(document.title || '').trim();
      const main = document.querySelector('[data-testid="stMain"], [role="main"], main, article');
      const raw = String((main && (main.innerText || main.textContent)) || (document.body && (document.body.innerText || document.body.textContent)) || '').replace(/\\s+/g, ' ').trim();
      sample = (title + '\\n' + raw).slice(0, 4000);
    } catch (_) {}
    let hasLoginForm = false;
    let hasUsernameField = false;
    let streamlit = false;
    try {
      hasLoginForm = !!document.querySelector('input[type="password"]');
      hasUsernameField = !!document.querySelector('input[type="email"], input[autocomplete="username"], input[aria-label*="логин" i], input[type="text"]');
      streamlit = !!document.querySelector('[data-testid="stApp"], [data-testid="stForm"]') || /streamlit/i.test(document.title || '');
    } catch (_) {}
    return {
      htmlLang,
      metaLang,
      charset: document.characterSet || document.charset || '',
      sample,
      title: String(document.title || ''),
      hasLoginForm,
      hasUsernameField,
      streamlit,
    };
  })()`;
}

function translateUrlForPage(pageUrl, engineId) {
  const raw = String(pageUrl || '').trim();
  if (!/^https?:/i.test(raw)) return '';
  const encoded = encodeURIComponent(raw);
  if (engineId === 'google') {
    return `https://translate.google.com/translate?sl=auto&tl=ru&u=${encoded}`;
  }
  return `https://translate.yandex.ru/translate?url=${encoded}`;
}

function isTranslateHost(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname.replace(/^www\./, '').toLowerCase();
    return (
      host === 'translate.yandex.ru' ||
      host === 'translate.yandex.com' ||
      host === 'translate.google.com' ||
      host === 'translate.google.ru'
    );
  } catch {
    return false;
  }
}

module.exports = {
  detectPageLanguage,
  langName,
  normalizeLang,
  isRussian,
  charsetHint,
  scriptHint,
  analyzeSample,
  languageFromContent,
  markupLanguage,
  hasRussianUiLabels,
  looksLikeStreamlitShell,
  looksLikeLoginUi,
  hintFromUrl,
  isNeverTranslateHost,
  translateSiteKey,
  listHasTranslateDismiss,
  addTranslateDismiss,
  translateSelectedUrl,
  collectPageLangSignalsSource,
  translateUrlForPage,
  isTranslateHost,
  LANG_NAMES,
  FOREIGN_NEWS_HOSTS,
  NEVER_TRANSLATE_HOSTS,
  MIN_CONTENT_LETTERS,
};
