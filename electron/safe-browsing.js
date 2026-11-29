'use strict';

/**
 * URL threat checks: local heuristics + optional Google Safe Browsing Lookup API v4.
 *
 * Policy:
 * - dangerous = real threat → UI blocks by default, user may override
 * - warn / unknown = caution → UI warns, does not hard-block
 */
const { net } = require('electron');

const cache = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000;

const DATA_LOSS_PATH =
  /wallet|seed|mnemonic|private[_\-]?key|recover|backup|export[_\-]?key|drain|claim[_\-]?airdrop|connect[_\-]?wallet/i;
const CRED_PATH = /login|signin|password|account|auth|verify|secure|update[_\-]?billing|webmail/i;
const EXE_PATH = /\.(exe|msi|scr|bat|cmd|ps1|js\.download)(\?|$)/i;

function cacheGet(url) {
  const hit = cache.get(url);
  if (!hit) return null;
  if (Date.now() > hit.exp) {
    cache.delete(url);
    return null;
  }
  return hit.value;
}

function cacheSet(url, value) {
  cache.set(url, { value, exp: Date.now() + CACHE_TTL_MS });
  if (cache.size > 500) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

function localHeuristics(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { dangerous: false, warn: false, reasons: [], score: 0 };
  }
  const reasons = [];
  let score = 0;
  const host = u.hostname || '';
  const path = (u.pathname || '').toLowerCase();
  const hay = `${path} ${u.search || ''}`;

  // Credential theft often uses IP + login path
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && CRED_PATH.test(hay)) {
    reasons.push('IP-адрес с формой входа — частый признак фишинга');
    score += 2;
  }

  // Very long punycode / lookalike hosts
  if (host.includes('xn--') && host.length > 24) {
    reasons.push('Подозрительный интернационализированный домен (punycode)');
    score += 1;
  }

  // Userinfo in URL (https://user:pass@host) — classic phishing trick
  if (u.username || u.password) {
    reasons.push('В адресе указаны логин/пароль — так маскируют фишинг');
    score += 2;
  }

  // Excessive subdomains
  const labels = host.split('.').filter(Boolean);
  if (labels.length >= 5) {
    reasons.push('Слишком много поддоменов');
    score += 1;
  }

  const brandHits = ['paypal', 'apple', 'google', 'microsoft', 'sber', 'yandex', 'vk', 'login'];
  for (const b of brandHits) {
    if (host.includes(b) && !host.endsWith(`${b}.com`) && !host.endsWith(`${b}.ru`) && host !== b) {
      if (CRED_PATH.test(hay)) {
        reasons.push(`Домен похож на бренд («${b}»), но это не официальный сайт`);
        score += 2;
        break;
      }
    }
  }

  // Data-loss / wallet drain patterns
  if (DATA_LOSS_PATH.test(hay)) {
    reasons.push('Страница связана с кошельком/ключами — риск потери средств или данных');
    score += 2;
  }

  // Free dynamic DNS / raw file hosts with credentials
  if (/\.(tk|ml|ga|cf|gq|zip|mov)(\.|$)/i.test(host) && CRED_PATH.test(hay)) {
    reasons.push('Редкая зона домена вместе с формой входа');
    score += 1;
  }

  // Direct executable download links
  if (EXE_PATH.test(path)) {
    reasons.push('Прямая ссылка на исполняемый файл');
    score += 1;
  }

  // HTTP login forms (no TLS)
  if (u.protocol === 'http:' && CRED_PATH.test(hay)) {
    reasons.push('Вход по незащищённому HTTP — данные могут перехватить');
    score += 1;
  }

  // Homograph / mixed-script host (latin + cyrillic)
  if (/[a-z]/i.test(host) && /[а-яё]/i.test(host)) {
    reasons.push('В адресе смешаны латиница и кириллица — так маскируют банки и почту');
    score += 2;
  }

  // Free hosting + credentials / wallet
  if (
    /\.(github\.io|gitlab\.io|pages\.dev|vercel\.app|netlify\.app|web\.app|firebaseapp\.com|workers\.dev)(\.|$)/i.test(
      host
    ) &&
    (CRED_PATH.test(hay) || DATA_LOSS_PATH.test(hay))
  ) {
    reasons.push('Форма входа на бесплатном хостинге — частый фишинг');
    score += 2;
  }

  const extraBrands = ['sberbank', 'gosuslugi', 'tinkoff', 'alfabank', 'ozon', 'wildberries'];
  for (const b of extraBrands) {
    if (host.includes(b) && !host.endsWith(`${b}.ru`) && !host.endsWith(`${b}.com`) && CRED_PATH.test(hay)) {
      reasons.push(`Домен похож на «${b}», но это не официальный сайт`);
      score += 2;
      break;
    }
  }

  // @ already counted via userinfo; also encoded @
  if (/%40|%00|%0d|%0a/i.test(url) && CRED_PATH.test(hay)) {
    reasons.push('В адресе спрятаны служебные символы');
    score += 1;
  }

  return {
    // Real local danger only on strong combined signals
    dangerous: score >= 3,
    warn: score >= 1 && score < 3,
    reasons,
    score,
    source: 'local',
  };
}

function postJson(url, body) {
  return new Promise((resolve, reject) => {
    const request = net.request({ method: 'POST', url });
    request.setHeader('Content-Type', 'application/json');
    let data = '';
    request.on('response', (response) => {
      response.on('data', (chunk) => {
        data += chunk;
      });
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, json: data ? JSON.parse(data) : {} });
        } catch (err) {
          reject(err);
        }
      });
    });
    request.on('error', reject);
    request.write(JSON.stringify(body));
    request.end();
  });
}

async function googleSafeBrowsing(url, apiKey) {
  if (!apiKey) return null;
  const endpoint =
    'https://safebrowsing.googleapis.com/v4/threatMatches:find?key=' + encodeURIComponent(apiKey);
  try {
    const res = await postJson(endpoint, {
      client: { clientId: 'schai-desktop', clientVersion: '1.0.0' },
      threatInfo: {
        threatTypes: [
          'MALWARE',
          'SOCIAL_ENGINEERING',
          'UNWANTED_SOFTWARE',
          'POTENTIALLY_HARMFUL_APPLICATION',
        ],
        platformTypes: ['ANY_PLATFORM'],
        threatEntryTypes: ['URL'],
        threatEntries: [{ url }],
      },
    });
    if (res.status !== 200) return { dangerous: false, reasons: [], source: 'google', error: res.status };
    const matches = res.json.matches || [];
    if (!matches.length) return { dangerous: false, reasons: [], source: 'google' };
    const types = [...new Set(matches.map((m) => m.threatType).filter(Boolean))];
    return {
      dangerous: true,
      warn: true,
      reasons: types.map((t) => `Google Safe Browsing: ${t}`),
      source: 'google',
      matches,
    };
  } catch (err) {
    return { dangerous: false, reasons: [], source: 'google', error: String(err.message || err) };
  }
}

/**
 * @returns {Promise<{ dangerous: boolean, warn: boolean, unknown?: boolean, reasons: string[], source: string }>}
 */
async function checkUrl(url, { apiKey, enableGoogle = true } = {}) {
  if (!url || !/^https?:/i.test(url)) {
    return { dangerous: false, warn: false, reasons: [], source: 'skip' };
  }
  const cached = cacheGet(url);
  if (cached) return cached;

  const local = localHeuristics(url);
  let google = null;
  if (enableGoogle && apiKey) {
    google = await googleSafeBrowsing(url, apiKey);
  }

  const reasons = [...(local.reasons || [])];
  if (google?.reasons?.length) reasons.push(...google.reasons);
  const unknown = !!(apiKey && google?.error);
  if (unknown) {
    reasons.push('Не удалось проверить URL через Google Safe Browsing — решайте осторожно');
  }

  const result = {
    // API failure is NOT a real confirmed threat
    dangerous: !!(local.dangerous || google?.dangerous),
    warn: !!(local.warn || google?.warn || unknown),
    unknown,
    reasons: [...new Set(reasons)],
    source: google?.dangerous ? 'google' : local.source,
    score: local.score || 0,
  };
  if (!result.unknown) cacheSet(url, result);
  return result;
}

module.exports = { checkUrl, localHeuristics };
