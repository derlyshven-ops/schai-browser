'use strict';

/**
 * Pull the user's search text out of a Google / Yandex / etc. results URL.
 * Used by the address-bar suggest dropdown (not Chromium Keychain).
 */
const SEARCH_QUERY_RULES = [
  { host: /(?:^|\.)google\./i, keys: ['q'] },
  { host: /(?:^|\.)(yandex\.|ya\.ru$)/i, keys: ['text', 'q'] },
  { host: /(?:^|\.)bing\.com$/i, keys: ['q'] },
  { host: /(?:^|\.)duckduckgo\.com$/i, keys: ['q'] },
  { host: /(?:^|\.)search\.yahoo\./i, keys: ['p'] },
  { host: /(?:^|\.)go\.mail\.ru$/i, keys: ['q'] },
  { host: /(?:^|\.)mail\.ru$/i, keys: ['q'] },
  { host: /(?:^|\.)search\.brave\.com$/i, keys: ['q'] },
  { host: /(?:^|\.)ecosia\.org$/i, keys: ['q'] },
  { host: /(?:^|\.)startpage\.com$/i, keys: ['query', 'q'] },
];

function extractSearchQueryFromUrl(pageUrl) {
  try {
    const u = new URL(String(pageUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const host = u.hostname.replace(/^www\./i, '');
    const rule = SEARCH_QUERY_RULES.find((r) => r.host.test(host));
    if (!rule) return '';
    for (const key of rule.keys) {
      const v = String(u.searchParams.get(key) || '').trim();
      if (v) return v;
    }
  } catch (_) {
    /* ignore */
  }
  return '';
}

function collectSearchQueries(historyItems, limit = 80) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(historyItems) ? historyItems : []) {
    const query = extractSearchQueryFromUrl(item && item.url);
    if (!query) continue;
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ query, visitedAt: item.visitedAt || '' });
    if (out.length >= limit) break;
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { extractSearchQueryFromUrl, collectSearchQueries };
}
