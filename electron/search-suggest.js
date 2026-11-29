'use strict';

/**
 * Live omnibox suggestions from the selected search engine.
 * Yandex / Google Firefox-format APIs. Schai has no suggest endpoint → Yandex.
 * Safe-search params when the engine supports them. Caller cancels in-flight.
 */

const { net } = require('electron');

const DEFAULT_LIMIT = 6;
const TIMEOUT_MS = 2800;

function engineOf(id) {
  const key = String(id || 'yandex').toLowerCase();
  if (key === 'google') return 'google';
  return 'yandex';
}

function suggestEndpoint(query, engineId) {
  const q = encodeURIComponent(String(query || '').trim());
  if (!q) return '';
  if (engineOf(engineId) === 'google') {
    return (
      'https://suggestqueries.google.com/complete/search?client=firefox&hl=ru&gl=ru&safe=active&q=' +
      q
    );
  }
  // Firefox-compatible Yandex suggest. uil=ru + v=4; no adult vertical.
  return 'https://suggest.yandex.ru/suggest-ff.cgi?uil=ru&v=4&html=0&part=' + q;
}

function parseFirefoxSuggest(raw, typed) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
  const typedNorm = String(typed || '').trim().toLowerCase();
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const text = String(Array.isArray(item) ? item[0] : item || '').trim();
    if (!text || text.length > 120) continue;
    const key = text.toLowerCase();
    if (seen.has(key) || key === typedNorm) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= 12) break;
  }
  return out;
}

function getJson(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (!url) {
      reject(new Error('empty-url'));
      return;
    }
    let settled = false;
    const request = net.request({ method: 'GET', url });
    request.setHeader('Accept', 'application/json,text/javascript,*/*');
    request.setHeader('Accept-Language', 'ru-RU,ru,en');
    const timer = setTimeout(() => {
      try {
        request.abort();
      } catch (_) {
        /* ignore */
      }
      if (!settled) {
        settled = true;
        reject(new Error('timeout'));
      }
    }, TIMEOUT_MS);
    const abort = () => {
      clearTimeout(timer);
      try {
        request.abort();
      } catch (_) {
        /* ignore */
      }
      if (!settled) {
        settled = true;
        const err = new Error('aborted');
        err.aborted = true;
        reject(err);
      }
    };
    if (signal) {
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
    }
    let body = '';
    request.on('response', (response) => {
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 200_000) {
          abort();
        }
      });
      response.on('end', () => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        if (response.statusCode !== 200) {
          reject(new Error('http-' + response.statusCode));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    request.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });
    request.end();
  });
}

/**
 * @returns {Promise<{ engine: string, queries: string[] }>}
 */
async function fetchSearchSuggest(query, { engineId = 'yandex', signal, limit = DEFAULT_LIMIT } = {}) {
  const typed = String(query || '').trim();
  if (!typed || typed.length > 80) return { engine: engineOf(engineId), queries: [] };
  // URLs / hosts: do not call the search API
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) || /^https?:/i.test(typed)) {
    return { engine: engineOf(engineId), queries: [] };
  }
  const engine = engineOf(engineId);
  const url = suggestEndpoint(typed, engine);
  const json = await getJson(url, { signal });
  return {
    engine,
    queries: parseFirefoxSuggest(json, typed).slice(0, Math.max(1, Number(limit) || DEFAULT_LIMIT)),
  };
}

module.exports = {
  fetchSearchSuggest,
  suggestEndpoint,
  parseFirefoxSuggest,
  engineOf,
};
