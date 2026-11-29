'use strict';

/**
 * 0.45.107 mirrored Google cookies from persist:schai-auth-chrome into the
 * default session. Google normally keeps these cookies host-only on
 * accounts.google.com; the mirrored .accounts.google.com variants conflict
 * with them and redirect Docs/Sheets to /CookieMismatch.
 */
const LEGACY_DUPLICATE_NAMES = Object.freeze([
  'ACCOUNT_CHOOSER',
  'LSID',
  'SMSV',
  'OTZ',
]);

async function expireDomainCookie(cookies, cookie) {
  await cookies.set({
    url: 'https://accounts.google.com/',
    name: cookie.name,
    value: '',
    domain: '.accounts.google.com',
    path: cookie.path || '/',
    secure: true,
    httpOnly: !!cookie.httpOnly,
    sameSite: cookie.sameSite && cookie.sameSite !== 'unspecified'
      ? cookie.sameSite
      : undefined,
    expirationDate: 1,
  });
}

async function repairLegacyGoogleCookies(ses) {
  if (!ses?.cookies?.get || !ses.cookies.set) {
    return { repaired: 0, names: [] };
  }

  const all = await ses.cookies.get({ url: 'https://accounts.google.com/' });
  const repaired = [];
  const seen = new Set();

  for (const name of LEGACY_DUPLICATE_NAMES) {
    const matches = all.filter((cookie) => cookie.name === name);
    const hasHostOnly = matches.some((cookie) => cookie.domain === 'accounts.google.com');
    const legacy = matches.find((cookie) => cookie.domain === '.accounts.google.com');
    if (!hasHostOnly || !legacy) continue;
    await expireDomainCookie(ses.cookies, legacy);
    repaired.push(name);
    seen.add(name);
  }

  const byName = new Map();
  for (const cookie of all) {
    if (cookie.domain !== '.accounts.google.com') continue;
    if (!byName.has(cookie.name)) byName.set(cookie.name, []);
    byName.get(cookie.name).push(cookie);
  }
  for (const [name, legacyCookies] of byName) {
    if (seen.has(name)) continue;
    const hasHostOnly = all.some(
      (cookie) => cookie.name === name && cookie.domain === 'accounts.google.com'
    );
    if (!hasHostOnly) continue;
    for (const legacy of legacyCookies) {
      await expireDomainCookie(ses.cookies, legacy);
    }
    repaired.push(name);
  }

  if (repaired.length && typeof ses.cookies.flushStore === 'function') {
    await ses.cookies.flushStore();
  }
  return { repaired: repaired.length, names: repaired };
}

function isGoogleAccountsUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return /(^|\.)accounts\.google\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}

module.exports = {
  LEGACY_DUPLICATE_NAMES,
  repairLegacyGoogleCookies,
  isGoogleAccountsUrl,
};
