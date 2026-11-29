'use strict';

/**
 * Password vault with optional master-password (PBKDF2 + AES-256-GCM).
 * At rest: secret-store (file-backed AES on macOS, DPAPI on Windows).
 * Never Electron safeStorage on darwin — that shows «Schai Safe Storage».
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const secretStore = require('./secret-store');
const { randomUUID } = require('crypto');

const PBKDF2_ITERS = 310000;
const KEY_LEN = 32;
const DEFAULT_LOCK_MINUTES = 15;

/** @type {null | { key: Buffer, cache: { items: any[] }, timer: NodeJS.Timeout | null, userDataPath: string }} */
let session = null;

function metaPath(userDataPath) {
  return path.join(userDataPath, 'passwords.meta.json');
}
function vaultPath(userDataPath) {
  return path.join(userDataPath, 'passwords.vault');
}
function legacyBin(userDataPath) {
  return path.join(userDataPath, 'passwords.bin');
}
function legacyJson(userDataPath) {
  return path.join(userDataPath, 'passwords.json');
}

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    /* fallback */
  }
  return fallback;
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function loadMeta(userDataPath) {
  return readJson(metaPath(userDataPath), {
    v: 1,
    hasMaster: false,
    salt: '',
    verifier: '',
    lockMinutes: DEFAULT_LOCK_MINUTES,
  });
}

function saveMeta(userDataPath, meta) {
  writeJson(metaPath(userDataPath), meta);
}

function deriveKey(password, saltBuf) {
  return crypto.pbkdf2Sync(String(password), saltBuf, PBKDF2_ITERS, KEY_LEN, 'sha512');
}

function verifierOf(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

function aesEncrypt(key, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]);
}

function aesDecrypt(key, blob) {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const data = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function osCryptoAvailable() {
  return secretStore.isEncryptionAvailable();
}

function wrapForDisk(userDataPath, buf) {
  return secretStore.encryptString(userDataPath, buf.toString('base64'));
}

function unwrapFromDisk(userDataPath, raw) {
  const b64 = secretStore.decryptString(userDataPath, raw);
  return Buffer.from(b64, 'base64');
}

function loadLegacyItems(userDataPath) {
  try {
    const enc = legacyBin(userDataPath);
    if (fs.existsSync(enc)) {
      try {
        const raw = fs.readFileSync(enc);
        const text = secretStore.decryptString(userDataPath, raw);
        if (process.platform === 'darwin' && !secretStore.isLocalBlob(raw)) {
          try {
            fs.writeFileSync(enc, secretStore.encryptString(userDataPath, text));
          } catch (_) {
            /* keep reading; migrate on next save */
          }
        }
        return JSON.parse(text).items || [];
      } catch (_) {
        return [];
      }
    }
    const plain = legacyJson(userDataPath);
    if (fs.existsSync(plain)) {
      const data = JSON.parse(fs.readFileSync(plain, 'utf8'));
      if (osCryptoAvailable()) {
        fs.writeFileSync(
          legacyBin(userDataPath),
          secretStore.encryptString(userDataPath, JSON.stringify(data))
        );
        fs.unlinkSync(plain);
      }
      return data.items || [];
    }
  } catch (_) {
    /* empty */
  }
  return [];
}

function clearLegacy(userDataPath) {
  for (const p of [legacyBin(userDataPath), legacyJson(userDataPath)]) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) {
      /* ignore */
    }
  }
}

function persistVault(userDataPath, key, data) {
  const blob = aesEncrypt(key, JSON.stringify(data));
  const wrapped = wrapForDisk(userDataPath, blob);
  fs.writeFileSync(vaultPath(userDataPath), wrapped);
}

function readVault(userDataPath, key) {
  const file = vaultPath(userDataPath);
  if (!fs.existsSync(file)) return { items: [] };
  const raw = fs.readFileSync(file);
  const blob = unwrapFromDisk(userDataPath, raw);
  if (process.platform === 'darwin' && !secretStore.isLocalBlob(raw)) {
    try {
      persistVault(userDataPath, key, JSON.parse(aesDecrypt(key, blob)));
    } catch (_) {
      /* keep reading the Keychain wrapper until rewrite succeeds */
    }
  }
  return JSON.parse(aesDecrypt(key, blob));
}

function touchSessionTimer(userDataPath) {
  if (!session || session.userDataPath !== userDataPath) return;
  const meta = loadMeta(userDataPath);
  const mins = Math.max(1, Math.min(240, Number(meta.lockMinutes) || DEFAULT_LOCK_MINUTES));
  if (session.timer) clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    lock(userDataPath);
  }, mins * 60 * 1000);
  if (session.timer.unref) session.timer.unref();
}

function status(userDataPath) {
  const meta = loadMeta(userDataPath);
  const unlocked = !!(session && session.userDataPath === userDataPath && session.key);
  const hasFiles =
    fs.existsSync(vaultPath(userDataPath)) ||
    fs.existsSync(legacyBin(userDataPath)) ||
    fs.existsSync(legacyJson(userDataPath));
  let count = null;
  if (unlocked && session?.cache) count = (session.cache.items || []).length;
  else if (!meta.hasMaster && !hasFiles) count = 0;
  return {
    hasMaster: !!meta.hasMaster,
    unlocked: meta.hasMaster ? unlocked : true,
    lockMinutes: meta.lockMinutes || DEFAULT_LOCK_MINUTES,
    count,
  };
}

function isUnlocked(userDataPath) {
  const meta = loadMeta(userDataPath);
  if (!meta.hasMaster) return true;
  return !!(session && session.userDataPath === userDataPath && session.key);
}

function lock(userDataPath) {
  if (session && session.userDataPath === userDataPath) {
    if (session.timer) clearTimeout(session.timer);
    if (session.key) session.key.fill(0);
    session = null;
  }
  return status(userDataPath);
}

function unlock(userDataPath, password) {
  const meta = loadMeta(userDataPath);
  if (!meta.hasMaster) {
    return { ok: true, ...status(userDataPath) };
  }
  const salt = Buffer.from(meta.salt, 'hex');
  const key = deriveKey(password, salt);
  const got = Buffer.from(verifierOf(key), 'utf8');
  const want = Buffer.from(String(meta.verifier || ''), 'utf8');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    key.fill(0);
    return { ok: false, error: 'Неверный мастер-пароль' };
  }
  let cache;
  try {
    cache = readVault(userDataPath, key);
  } catch (err) {
    key.fill(0);
    return { ok: false, error: 'Не удалось открыть хранилище' };
  }
  if (session?.timer) clearTimeout(session.timer);
  session = { key, cache, timer: null, userDataPath };
  touchSessionTimer(userDataPath);
  return { ok: true, ...status(userDataPath) };
}

function setMasterPassword(userDataPath, password, { lockMinutes } = {}) {
  const pwd = String(password || '');
  if (pwd.length < 12) return { ok: false, error: 'Мастер-пароль: минимум 12 символов' };
  if (loadMeta(userDataPath).hasMaster) {
    return { ok: false, error: 'Для смены нужен текущий мастер-пароль' };
  }

  let items = [];
  if (isUnlocked(userDataPath) && session?.cache) {
    items = session.cache.items || [];
  } else if (!loadMeta(userDataPath).hasMaster) {
    items = loadLegacyItems(userDataPath);
  } else {
    return { ok: false, error: 'Сначала разблокируйте хранилище' };
  }

  const salt = crypto.randomBytes(16);
  const key = deriveKey(pwd, salt);
  const meta = {
    v: 1,
    hasMaster: true,
    salt: salt.toString('hex'),
    verifier: verifierOf(key),
    lockMinutes: Math.max(1, Math.min(240, Number(lockMinutes) || loadMeta(userDataPath).lockMinutes || DEFAULT_LOCK_MINUTES)),
  };
  const data = { items };
  persistVault(userDataPath, key, data);
  saveMeta(userDataPath, meta);
  clearLegacy(userDataPath);
  if (session?.timer) clearTimeout(session.timer);
  session = { key, cache: data, timer: null, userDataPath };
  touchSessionTimer(userDataPath);
  return { ok: true, ...status(userDataPath) };
}

function changeMasterPassword(userDataPath, currentPassword, newPassword, { lockMinutes } = {}) {
  const meta = loadMeta(userDataPath);
  if (!meta.hasMaster) return setMasterPassword(userDataPath, newPassword, { lockMinutes });
  const unlocked = unlock(userDataPath, currentPassword);
  if (!unlocked.ok) return unlocked;
  const nextPassword = String(newPassword || '');
  if (nextPassword.length < 12) {
    return { ok: false, error: 'Новый мастер-пароль: минимум 12 символов' };
  }

  const items = [...(session.cache.items || [])];
  const salt = crypto.randomBytes(16);
  const key = deriveKey(nextPassword, salt);
  const nextMeta = {
    v: 1,
    hasMaster: true,
    salt: salt.toString('hex'),
    verifier: verifierOf(key),
    lockMinutes: Math.max(
      1,
      Math.min(240, Number(lockMinutes) || meta.lockMinutes || DEFAULT_LOCK_MINUTES)
    ),
  };
  persistVault(userDataPath, key, { items });
  saveMeta(userDataPath, nextMeta);
  if (session?.timer) clearTimeout(session.timer);
  if (session?.key) session.key.fill(0);
  session = { key, cache: { items }, timer: null, userDataPath };
  touchSessionTimer(userDataPath);
  return { ok: true, ...status(userDataPath) };
}

function removeMasterPassword(userDataPath, password) {
  const unlocked = unlock(userDataPath, password);
  if (!unlocked.ok) return unlocked;
  const items = session.cache.items || [];
  const payload = JSON.stringify({ items });
  if (osCryptoAvailable()) {
    fs.writeFileSync(legacyBin(userDataPath), secretStore.encryptString(userDataPath, payload));
  } else {
    throw new Error('Защищённое хранилище недоступно; снять мастер-пароль нельзя');
  }
  try {
    if (fs.existsSync(vaultPath(userDataPath))) fs.unlinkSync(vaultPath(userDataPath));
  } catch (_) {
    /* ignore */
  }
  saveMeta(userDataPath, {
    v: 1,
    hasMaster: false,
    salt: '',
    verifier: '',
    lockMinutes: loadMeta(userDataPath).lockMinutes || DEFAULT_LOCK_MINUTES,
  });
  lock(userDataPath);
  return { ok: true, ...status(userDataPath) };
}

function setLockMinutes(userDataPath, minutes) {
  const meta = loadMeta(userDataPath);
  meta.lockMinutes = Math.max(1, Math.min(240, Number(minutes) || DEFAULT_LOCK_MINUTES));
  saveMeta(userDataPath, meta);
  if (isUnlocked(userDataPath)) touchSessionTimer(userDataPath);
  return status(userDataPath);
}

function ensureMigratedWithoutMaster(userDataPath) {
  const meta = loadMeta(userDataPath);
  if (meta.hasMaster) return;
  // legacy path continues to work via getItems
}

function getItems(userDataPath) {
  const meta = loadMeta(userDataPath);
  if (meta.hasMaster) {
    if (!isUnlocked(userDataPath)) return [];
    return session.cache.items || [];
  }
  return loadLegacyItems(userDataPath);
}

function saveItems(userDataPath, items) {
  const meta = loadMeta(userDataPath);
  const data = { items };
  if (meta.hasMaster) {
    if (!isUnlocked(userDataPath)) throw new Error('Хранилище паролей заблокировано');
    persistVault(userDataPath, session.key, data);
    session.cache = data;
    touchSessionTimer(userDataPath);
    return;
  }
  const payload = JSON.stringify(data);
  if (osCryptoAvailable()) {
    fs.writeFileSync(legacyBin(userDataPath), secretStore.encryptString(userDataPath, payload));
    if (fs.existsSync(legacyJson(userDataPath))) fs.unlinkSync(legacyJson(userDataPath));
  } else {
    throw new Error(
      'Защищённое хранилище недоступно; задайте мастер-пароль перед сохранением'
    );
  }
}

function searchPasswords(userDataPath, query) {
  if (!isUnlocked(userDataPath)) return { locked: true, items: [] };
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 2) return { locked: false, items: [] };
  const items = getItems(userDataPath)
    .filter((item) => {
      const origin = String(item.origin || '');
      let host = '';
      try {
        host = new URL(origin).hostname;
      } catch (_) {
        host = origin;
      }
      const hay = `${origin} ${host} ${item.username || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .slice(0, 30)
    .map((item) => ({
      id: item.id,
      origin: item.origin,
      username: item.username,
      password: item.password || '',
    }));
  return { locked: false, items };
}

function listPasswordsPublic(userDataPath) {
  const meta = loadMeta(userDataPath);
  if (meta.hasMaster && !isUnlocked(userDataPath)) {
    return { locked: true, items: [] };
  }
  return {
    locked: false,
    items: getItems(userDataPath).map((p) => ({
      id: p.id,
      origin: p.origin,
      username: p.username,
      hasPassword: !!p.password,
      updatedAt: p.updatedAt,
    })),
  };
}

function upsertPassword(userDataPath, { origin, username, password, replaceId }) {
  if (!isUnlocked(userDataPath)) throw new Error('Хранилище паролей заблокировано');
  const user = String(username || '').trim();
  const pass = String(password || '');
  const storedUser = user || 'аккаунт';
  if (!origin || !pass) throw new Error('Нужны origin и пароль');
  const items = getItems(userDataPath);
  let idx = -1;
  if (replaceId) idx = items.findIndex((p) => p.id === replaceId);
  if (idx < 0) idx = items.findIndex((p) => p.origin === origin && p.username === storedUser);
  if (idx < 0) {
    idx = items.findIndex((p) => originsCompatible(p.origin, origin) && p.username === storedUser);
  }
  // Keep the originally saved origin on update so a change-password page
  // (account.example.com) does not orphan fill on the login host.
  const storedOrigin =
    idx >= 0 && items[idx].origin && originsCompatible(items[idx].origin, origin)
      ? items[idx].origin
      : origin;
  const row = {
    id: idx >= 0 ? items[idx].id : randomUUID(),
    origin: storedOrigin,
    username: storedUser,
    password: pass,
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) items[idx] = row;
  else items.unshift(row);
  const next = items.filter((p) => {
    if (p.id === row.id) return true;
    if (p.username !== storedUser) return true;
    return !originsCompatible(p.origin, origin);
  });
  saveItems(userDataPath, next);
  return listPasswordsPublic(userDataPath);
}

function removePassword(userDataPath, id) {
  if (!isUnlocked(userDataPath)) throw new Error('Хранилище паролей заблокировано');
  const items = getItems(userDataPath).filter((p) => p.id !== id);
  saveItems(userDataPath, items);
  return listPasswordsPublic(userDataPath);
}

function hostnameOf(origin) {
  try {
    return new URL(origin).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

const MULTI_PART_TLD = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'com.br',
  'com.tr',
  'com.ua',
  'in.ua',
  'co.jp',
  'or.jp',
  'ne.jp',
  'com.cn',
  'com.hk',
  'co.in',
  'com.mx',
]);

const PUBLIC_SUFFIX_HOSTS = new Set([
  'github.io',
  'gitlab.io',
  'herokuapp.com',
  'netlify.app',
  'vercel.app',
  'pages.dev',
  'web.app',
  'firebaseapp.com',
  'blogspot.com',
  'wordpress.com',
  'azurewebsites.net',
  'cloudfront.net',
  'appspot.com',
]);

/** eTLD+1, with a small public-suffix guard so foo.github.io ≠ bar.github.io. */
function registrableDomain(host) {
  const h = String(host || '')
    .replace(/^www\./i, '')
    .toLowerCase();
  const parts = h.split('.').filter(Boolean);
  if (parts.length < 2) return h;
  const last2 = parts.slice(-2).join('.');
  if (PUBLIC_SUFFIX_HOSTS.has(last2)) return h;
  if (MULTI_PART_TLD.has(last2) && parts.length >= 3) return parts.slice(-3).join('.');
  return last2;
}

/** Match exact origin, www, parent/child host, or sibling hosts on the same site. */
function originsCompatible(savedOrigin, pageOrigin) {
  if (!savedOrigin || !pageOrigin) return false;
  if (savedOrigin === pageOrigin) return true;
  try {
    const a = new URL(savedOrigin);
    const b = new URL(pageOrigin);
    if (a.protocol !== b.protocol) return false;
    const ha = hostnameOf(savedOrigin);
    const hb = hostnameOf(pageOrigin);
    if (!ha || !hb) return false;
    if (ha === hb) return true;
    if (hb.endsWith(`.${ha}`) || ha.endsWith(`.${hb}`)) return true;
    const ra = registrableDomain(ha);
    const rb = registrableDomain(hb);
    return !!ra && ra === rb;
  } catch {
    return false;
  }
}

function findPasswordForOrigin(userDataPath, origin) {
  if (!isUnlocked(userDataPath)) return [];
  const items = getItems(userDataPath).filter(
    (p) => originsCompatible(p.origin, origin) && p.password
  );
  // Prefer exact origin, then www-equivalent host, then broader subdomain matches.
  return items.sort((x, y) => {
    const xe = x.origin === origin ? 0 : hostnameOf(x.origin) === hostnameOf(origin) ? 1 : 2;
    const ye = y.origin === origin ? 0 : hostnameOf(y.origin) === hostnameOf(origin) ? 1 : 2;
    return xe - ye;
  });
}

function findPasswordMatch(userDataPath, origin, username) {
  if (!isUnlocked(userDataPath)) return null;
  return (
    getItems(userDataPath).find(
      (p) => originsCompatible(p.origin, origin) && p.username === username
    ) || null
  );
}

/**
 * Decide save vs update vs skip for captured credentials.
 * - same origin+username+password → ignore (already stored)
 * - same username, new password → update password
 * - one saved login on origin, username changed → update login (and password if needed)
 * - empty username + one saved login + new password → update that login
 * - otherwise first-save (or ignore if username and uniqueness are missing)
 */
function classifyCredentialOffer(items, origin, username, password) {
  const user = String(username || '').trim();
  const pass = String(password || '');
  if (!origin || !pass) return { action: 'ignore', reason: 'empty' };

  const compatible = (items || []).filter((p) => originsCompatible(p.origin, origin));

  if (user) {
    const sameUser = compatible.find((p) => p.username === user);
    if (sameUser) {
      if (sameUser.password === pass) return { action: 'same', existing: sameUser };
      return { action: 'update', reason: 'password', existing: sameUser };
    }
    if (compatible.length === 1) {
      const existing = compatible[0];
      return {
        action: 'update',
        reason: existing.password === pass ? 'username' : 'username-password',
        existing,
      };
    }
    return { action: 'save' };
  }

  if (compatible.length === 1) {
    const existing = compatible[0];
    if (existing.password === pass) return { action: 'same', existing, useUsername: existing.username };
    return {
      action: 'update',
      reason: 'password',
      existing,
      useUsername: existing.username,
    };
  }
  // Streamlit / SPA may snapshot the password before the username field is
  // re-read. Still offer save — chrome shows «аккаунт» if the login is empty.
  if (pass) return { action: 'save', reason: user ? '' : 'username-missing' };
  return { action: 'ignore', reason: 'empty' };
}

function classifyOffer(userDataPath, { origin, username, password } = {}) {
  if (!isUnlocked(userDataPath)) return { action: 'pending', reason: 'locked' };
  return classifyCredentialOffer(getItems(userDataPath), origin, username, password);
}

module.exports = {
  status,
  isUnlocked,
  lock,
  unlock,
  setMasterPassword,
  changeMasterPassword,
  removeMasterPassword,
  setLockMinutes,
  listPasswordsPublic,
  searchPasswords,
  upsertPassword,
  removePassword,
  findPasswordForOrigin,
  findPasswordMatch,
  classifyCredentialOffer,
  classifyOffer,
  originsCompatible,
  registrableDomain,
  ensureMigratedWithoutMaster,
};
