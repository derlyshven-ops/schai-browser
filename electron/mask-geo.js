'use strict';

/**
 * Keep Mask fingerprint (TZ / languages / geolocation) aligned with proxy exit.
 * Bad IP reputation is out of scope — this only removes easy geo mismatches.
 */

/** ISO country → locale + approximate capital coords (for geolocation spoof). */
const GEO_BY_COUNTRY = {
  RU: {
    country: 'RU',
    timeZone: 'Europe/Moscow',
    languages: ['ru-RU', 'ru', 'en-US', 'en'],
    language: 'ru-RU',
    lat: 55.7558,
    lon: 37.6173,
  },
  BY: {
    country: 'BY',
    timeZone: 'Europe/Minsk',
    languages: ['ru-RU', 'ru', 'be', 'en-US', 'en'],
    language: 'ru-RU',
    lat: 53.9045,
    lon: 27.5615,
  },
  KZ: {
    country: 'KZ',
    timeZone: 'Asia/Almaty',
    languages: ['ru-RU', 'ru', 'kk', 'en-US', 'en'],
    language: 'ru-RU',
    lat: 43.222,
    lon: 76.8512,
  },
  UA: {
    country: 'UA',
    timeZone: 'Europe/Kyiv',
    languages: ['uk-UA', 'uk', 'ru', 'en-US', 'en'],
    language: 'uk-UA',
    lat: 50.4501,
    lon: 30.5234,
  },
  DE: {
    country: 'DE',
    timeZone: 'Europe/Berlin',
    languages: ['de-DE', 'de', 'en-US', 'en'],
    language: 'de-DE',
    lat: 52.52,
    lon: 13.405,
  },
  NL: {
    country: 'NL',
    timeZone: 'Europe/Amsterdam',
    languages: ['nl-NL', 'nl', 'en-US', 'en'],
    language: 'nl-NL',
    lat: 52.3676,
    lon: 4.9041,
  },
  PL: {
    country: 'PL',
    timeZone: 'Europe/Warsaw',
    languages: ['pl-PL', 'pl', 'en-US', 'en'],
    language: 'pl-PL',
    lat: 52.2297,
    lon: 21.0122,
  },
  FI: {
    country: 'FI',
    timeZone: 'Europe/Helsinki',
    languages: ['fi-FI', 'fi', 'en-US', 'en'],
    language: 'fi-FI',
    lat: 60.1699,
    lon: 24.9384,
  },
  GB: {
    country: 'GB',
    timeZone: 'Europe/London',
    languages: ['en-GB', 'en', 'en-US'],
    language: 'en-GB',
    lat: 51.5074,
    lon: -0.1278,
  },
  US: {
    country: 'US',
    timeZone: 'America/New_York',
    languages: ['en-US', 'en'],
    language: 'en-US',
    lat: 40.7128,
    lon: -74.006,
  },
  TR: {
    country: 'TR',
    timeZone: 'Europe/Istanbul',
    languages: ['tr-TR', 'tr', 'en-US', 'en'],
    language: 'tr-TR',
    lat: 41.0082,
    lon: 28.9784,
  },
  AE: {
    country: 'AE',
    timeZone: 'Asia/Dubai',
    languages: ['ar-AE', 'ar', 'en-US', 'en'],
    language: 'ar-AE',
    lat: 25.2048,
    lon: 55.2708,
  },
  CZ: {
    country: 'CZ',
    timeZone: 'Europe/Prague',
    languages: ['cs-CZ', 'cs', 'en-US', 'en'],
    language: 'cs-CZ',
    lat: 50.0755,
    lon: 14.4378,
  },
  LT: {
    country: 'LT',
    timeZone: 'Europe/Vilnius',
    languages: ['lt-LT', 'lt', 'ru', 'en-US', 'en'],
    language: 'lt-LT',
    lat: 54.6872,
    lon: 25.2797,
  },
  LV: {
    country: 'LV',
    timeZone: 'Europe/Riga',
    languages: ['lv-LV', 'lv', 'ru', 'en-US', 'en'],
    language: 'lv-LV',
    lat: 56.9496,
    lon: 24.1052,
  },
  EE: {
    country: 'EE',
    timeZone: 'Europe/Tallinn',
    languages: ['et-EE', 'et', 'ru', 'en-US', 'en'],
    language: 'et-EE',
    lat: 59.437,
    lon: 24.7536,
  },
};

const COUNTRY_OPTIONS = [
  { value: 'auto', label: 'Авто (по IP выхода)' },
  { value: 'RU', label: 'Россия' },
  { value: 'BY', label: 'Беларусь' },
  { value: 'KZ', label: 'Казахстан' },
  { value: 'UA', label: 'Украина' },
  { value: 'DE', label: 'Германия' },
  { value: 'NL', label: 'Нидерланды' },
  { value: 'PL', label: 'Польша' },
  { value: 'FI', label: 'Финляндия' },
  { value: 'GB', label: 'Великобритания' },
  { value: 'US', label: 'США' },
  { value: 'TR', label: 'Турция' },
  { value: 'AE', label: 'ОАЭ' },
  { value: 'CZ', label: 'Чехия' },
  { value: 'LT', label: 'Литва' },
  { value: 'LV', label: 'Латвия' },
  { value: 'EE', label: 'Эстония' },
];

function normalizeCountry(code) {
  const c = String(code || '')
    .trim()
    .toUpperCase()
    .slice(0, 2);
  return /^[A-Z]{2}$/.test(c) ? c : '';
}

/** Date.getTimezoneOffset()-compatible minutes for an IANA zone. */
function timezoneOffsetMinutes(timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      timeZoneName: 'shortOffset',
      hour: 'numeric',
    }).formatToParts(new Date());
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    if (name === 'GMT' || name === 'UTC') return 0;
    const m = name.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
    if (!m) return 0;
    const sign = m[1] === '-' ? 1 : -1;
    return sign * (Number(m[2]) * 60 + Number(m[3] || 0));
  } catch {
    return 0;
  }
}

function geoPreset(country) {
  const c = normalizeCountry(country);
  const base = GEO_BY_COUNTRY[c];
  if (!base) return null;
  return {
    ...base,
    timezoneOffset: timezoneOffsetMinutes(base.timeZone),
  };
}

function languagesForCountry(country) {
  return geoPreset(country)?.languages || ['en-US', 'en'];
}

function applyGeoToFingerprint(fp, geo) {
  if (!fp || !geo) return fp;
  if (geo.timeZone) {
    fp.timeZone = geo.timeZone;
    fp.timezoneOffset =
      typeof geo.timezoneOffset === 'number'
        ? geo.timezoneOffset
        : timezoneOffsetMinutes(geo.timeZone);
  }
  if (Array.isArray(geo.languages) && geo.languages.length) {
    fp.languages = [...geo.languages];
    fp.language = geo.language || geo.languages[0];
  }
  if (geo.deny) {
    fp.geo = { deny: true, country: geo.country || '' };
  } else if (Number.isFinite(geo.lat) && Number.isFinite(geo.lon)) {
    fp.geo = {
      lat: Number(geo.lat),
      lon: Number(geo.lon),
      accuracy: Number(geo.accuracy) || 4000,
      country: geo.country || '',
    };
  }
  return fp;
}

function parseGeoJson(data) {
  if (!data || typeof data !== 'object') return null;
  const country = normalizeCountry(
    data.country_code || data.countryCode || data.country || data.country_code_iso
  );
  const timeZone =
    data.timezone?.id ||
    data.timezone?.name ||
    data.timezone ||
    data.time_zone?.id ||
    data.time_zone ||
    '';
  const lat = Number(data.latitude ?? data.lat);
  const lon = Number(data.longitude ?? data.lon ?? data.lng);
  const preset = country ? geoPreset(country) : null;
  const zone = String(timeZone || preset?.timeZone || '').trim();
  if (!zone && !preset) return null;
  return {
    country: country || preset?.country || '',
    timeZone: zone || preset.timeZone,
    timezoneOffset: zone ? timezoneOffsetMinutes(zone) : preset.timezoneOffset,
    languages: preset?.languages || languagesForCountry(country) || ['en-US', 'en'],
    language: preset?.language || (preset?.languages || ['en-US'])[0],
    lat: Number.isFinite(lat) ? lat : preset?.lat,
    lon: Number.isFinite(lon) ? lon : preset?.lon,
    accuracy: 5000,
    ip: data.ip || data.query || '',
  };
}

function sessionGetJson(ses, url, timeoutMs) {
  return new Promise((resolve) => {
    try {
      const { net } = require('electron');
      const req = net.request({ method: 'GET', url, session: ses });
      let body = '';
      const timer = setTimeout(() => {
        try {
          req.abort();
        } catch (_) {
          /* ignore */
        }
        resolve(null);
      }, timeoutMs);
      req.on('response', (res) => {
        res.on('data', (c) => {
          body += c;
          if (body.length > 200000) body = body.slice(0, 200000);
        });
        res.on('end', () => {
          clearTimeout(timer);
          try {
            resolve(JSON.parse(body));
          } catch {
            resolve(null);
          }
        });
      });
      req.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      req.end();
    } catch {
      resolve(null);
    }
  });
}

/**
 * Resolve exit geo through the Mask session (uses the proxy).
 */
async function lookupExitGeo(ses, { timeoutMs = 9000 } = {}) {
  const urls = ['https://ipwho.is/', 'https://ipapi.co/json/'];
  for (const url of urls) {
    const json = await sessionGetJson(ses, url, timeoutMs);
    if (json && (json.success === false || json.error)) continue;
    const geo = parseGeoJson(json);
    if (geo?.timeZone) return geo;
  }
  return null;
}

module.exports = {
  GEO_BY_COUNTRY,
  COUNTRY_OPTIONS,
  normalizeCountry,
  geoPreset,
  applyGeoToFingerprint,
  timezoneOffsetMinutes,
  lookupExitGeo,
  parseGeoJson,
};
