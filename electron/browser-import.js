'use strict';

/**
 * Import bookmarks / history / passwords from Chromium-based browsers
 * (Chrome, Edge, Yandex) and optional Chrome password CSV.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const browserData = require('./browser-data');
const passwordVault = require('./password-vault');

const CHROMIUM_EPOCH_MS = Date.UTC(1601, 0, 1);

const IS_MAC = process.platform === 'darwin';

// Keychain service names used by Chromium browsers on macOS to store the
// os_crypt master password. Needed to decrypt saved passwords.
const SAFE_STORAGE = {
  chrome: 'Chrome Safe Storage',
  edge: 'Microsoft Edge Safe Storage',
  yandex: 'Yandex Safe Storage',
  brave: 'Brave Safe Storage',
  vivaldi: 'Vivaldi Safe Storage',
  opera: 'Opera Safe Storage',
  chromium: 'Chromium Safe Storage',
  arc: 'Arc Safe Storage',
  comet: 'Comet Safe Storage',
};

// Some Chromium forks (Comet by Perplexity) live under a vendor subfolder whose
// exact name varies by version — pick the first candidate that exists on disk.
function firstExistingDir(cands) {
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch (_) {
      /* ignore */
    }
  }
  return cands[0];
}

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function browserRoots() {
  if (IS_MAC) {
    const app = path.join(os.homedir(), 'Library', 'Application Support');
    return [
      { id: 'chrome', name: 'Google Chrome', root: path.join(app, 'Google', 'Chrome'), safeStorage: SAFE_STORAGE.chrome },
      { id: 'edge', name: 'Microsoft Edge', root: path.join(app, 'Microsoft Edge'), safeStorage: SAFE_STORAGE.edge },
      { id: 'yandex', name: 'Яндекс Браузер', root: path.join(app, 'Yandex', 'YandexBrowser'), safeStorage: SAFE_STORAGE.yandex },
      { id: 'brave', name: 'Brave', root: path.join(app, 'BraveSoftware', 'Brave-Browser'), safeStorage: SAFE_STORAGE.brave },
      { id: 'vivaldi', name: 'Vivaldi', root: path.join(app, 'Vivaldi'), safeStorage: SAFE_STORAGE.vivaldi },
      { id: 'opera', name: 'Opera', root: path.join(app, 'com.operasoftware.Opera'), safeStorage: SAFE_STORAGE.opera },
      { id: 'arc', name: 'Arc', root: path.join(app, 'Arc', 'User Data'), safeStorage: SAFE_STORAGE.arc },
      { id: 'comet', name: 'Comet', root: firstExistingDir([path.join(app, 'Comet'), path.join(app, 'Perplexity', 'Comet'), path.join(app, 'Comet', 'User Data')]), safeStorage: SAFE_STORAGE.comet },
      { id: 'chromium', name: 'Chromium', root: path.join(app, 'Chromium'), safeStorage: SAFE_STORAGE.chromium },
    ];
  }
  const base = localAppData();
  return [
    { id: 'chrome', name: 'Google Chrome', root: path.join(base, 'Google', 'Chrome', 'User Data'), safeStorage: SAFE_STORAGE.chrome },
    { id: 'edge', name: 'Microsoft Edge', root: path.join(base, 'Microsoft', 'Edge', 'User Data'), safeStorage: SAFE_STORAGE.edge },
    { id: 'yandex', name: 'Яндекс Браузер', root: path.join(base, 'Yandex', 'YandexBrowser', 'User Data'), safeStorage: SAFE_STORAGE.yandex },
    { id: 'brave', name: 'Brave', root: path.join(base, 'BraveSoftware', 'Brave-Browser', 'User Data'), safeStorage: SAFE_STORAGE.brave },
    { id: 'comet', name: 'Comet', root: firstExistingDir([path.join(base, 'Perplexity', 'Comet', 'User Data'), path.join(base, 'Comet', 'User Data')]), safeStorage: SAFE_STORAGE.comet },
  ];
}

function readJson(file, fallback = null) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    /* ignore */
  }
  return fallback;
}

function profileDirs(root) {
  const out = [];
  const localState = readJson(path.join(root, 'Local State'), {});
  const cache = localState?.profile?.info_cache || {};
  const names = Object.keys(cache);
  if (names.length) {
    for (const dir of names) {
      const full = path.join(root, dir);
      if (fs.existsSync(full)) {
        out.push({
          dir,
          name: String(cache[dir]?.name || dir),
          path: full,
        });
      }
    }
  }
  if (!out.length) {
    for (const dir of ['Default', 'Profile 1', 'Profile 2', 'Profile 3']) {
      const full = path.join(root, dir);
      if (fs.existsSync(full)) out.push({ dir, name: dir === 'Default' ? 'Основной' : dir, path: full });
    }
  }
  // unique by path
  const seen = new Set();
  return out.filter((p) => {
    if (seen.has(p.path)) return false;
    seen.add(p.path);
    return true;
  });
}

function profileLoginInfo(profilePath) {
  const loginData = path.join(profilePath, 'Login Data');
  const yaPassman = path.join(profilePath, 'Ya Passman Data');
  if (fs.existsSync(yaPassman)) {
    return { hasLogins: true, loginKind: 'yandex', loginFile: yaPassman };
  }
  if (fs.existsSync(loginData)) {
    return { hasLogins: true, loginKind: 'chromium', loginFile: loginData };
  }
  return { hasLogins: false, loginKind: '', loginFile: '' };
}

function detectSources() {
  const sources = [];
  for (const b of browserRoots()) {
    if (!fs.existsSync(b.root)) continue;
    const profiles = profileDirs(b.root).map((p) => {
      const hasBookmarks = fs.existsSync(path.join(p.path, 'Bookmarks'));
      const hasHistory = fs.existsSync(path.join(p.path, 'History'));
      const login = profileLoginInfo(p.path);
      return {
        id: `${b.id}:${p.dir}`,
        browserId: b.id,
        browserName: b.name,
        profileDir: p.dir,
        profileName: p.name,
        path: p.path,
        root: b.root,
        safeStorage: b.safeStorage || '',
        hasBookmarks,
        hasHistory,
        hasLogins: login.hasLogins,
        loginKind: login.loginKind,
      };
    });
    const usable = profiles.filter((p) => p.hasBookmarks || p.hasHistory || p.hasLogins);
    if (usable.length) {
      sources.push({
        id: b.id,
        name: b.name,
        root: b.root,
        profiles: usable,
      });
    }
  }
  return sources;
}

function walkBookmarkNode(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'url' && node.url) {
    const url = String(node.url).trim();
    if (/^https?:\/\//i.test(url)) {
      out.push({
        title: String(node.name || url).slice(0, 200),
        url,
      });
    }
    return;
  }
  const children = node.children;
  if (Array.isArray(children)) {
    for (const child of children) walkBookmarkNode(child, out);
  }
}

function readChromiumBookmarks(profilePath) {
  const file = path.join(profilePath, 'Bookmarks');
  const data = readJson(file, null);
  if (!data?.roots) return [];
  const out = [];
  for (const key of Object.keys(data.roots)) {
    walkBookmarkNode(data.roots[key], out);
  }
  // dedupe by url keep first title
  const map = new Map();
  for (const b of out) {
    if (!map.has(b.url)) map.set(b.url, b);
  }
  return [...map.values()];
}

function copyDbToTemp(src) {
  const tmp = path.join(os.tmpdir(), `schai-import-${randomUUID()}.db`);
  fs.copyFileSync(src, tmp);
  for (const suffix of ['-wal', '-shm']) {
    try {
      if (fs.existsSync(src + suffix)) fs.copyFileSync(src + suffix, tmp + suffix);
    } catch (_) {
      /* ignore */
    }
  }
  return tmp;
}

function cleanupTempDb(tmp) {
  for (const p of [tmp, tmp + '-wal', tmp + '-shm']) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) {
      /* ignore */
    }
  }
}

function openSqliteCopy(src) {
  const { DatabaseSync } = require('node:sqlite');
  const tmp = copyDbToTemp(src);
  try {
    const db = new DatabaseSync(tmp, { readOnly: true });
    return { db, tmp };
  } catch (err) {
    cleanupTempDb(tmp);
    throw err;
  }
}

function chromiumTimeToIso(chromeTimeText) {
  try {
    const micros = BigInt(String(chromeTimeText || '0'));
    if (micros <= 0n) return new Date().toISOString();
    const ms = Number(micros / 1000n) + CHROMIUM_EPOCH_MS;
    if (!Number.isFinite(ms) || ms < 0) return new Date().toISOString();
    return new Date(ms).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function readChromiumHistory(profilePath, limit = 500) {
  const file = path.join(profilePath, 'History');
  if (!fs.existsSync(file)) return [];
  const { db, tmp } = openSqliteCopy(file);
  try {
    const rows = db
      .prepare(
        `SELECT url, title, CAST(last_visit_time AS TEXT) AS lvt
         FROM urls
         WHERE url LIKE 'http%'
         ORDER BY last_visit_time DESC
         LIMIT ?`
      )
      .all(Math.max(1, Math.min(2000, limit)));
    return rows
      .map((r) => ({
        title: String(r.title || r.url || '').slice(0, 200),
        url: String(r.url || '').trim(),
        visitedAt: chromiumTimeToIso(r.lvt),
      }))
      .filter((r) => /^https?:\/\//i.test(r.url));
  } finally {
    try {
      db.close();
    } catch (_) {}
    cleanupTempDb(tmp);
  }
}

function dpapiUnprotect(blob) {
  const b64 = Buffer.from(blob).toString('base64');
  const scriptPath = path.join(os.tmpdir(), `schai-dpapi-${randomUUID()}.ps1`);
  fs.writeFileSync(
    scriptPath,
    `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$b = [Convert]::FromBase64String(@'
${b64}
'@)
$p = [System.Security.Cryptography.ProtectedData]::Unprotect(
  $b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
)
[Convert]::ToBase64String($p)
`,
    'utf8'
  );
  try {
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    );
    if (r.status !== 0) {
      throw new Error(String(r.stderr || r.stdout || 'DPAPI error').slice(0, 240));
    }
    const out = String(r.stdout || '').trim();
    if (!out) throw new Error('DPAPI empty');
    return Buffer.from(out, 'base64');
  } finally {
    try {
      fs.unlinkSync(scriptPath);
    } catch (_) {}
  }
}

function macKeychainPassword(service) {
  // Chrome/Edge/etc. Safe Storage — NOT «Schai Safe Storage».
  // Shown only when the user imports passwords from another browser.
  const r = spawnSync('security', ['find-generic-password', '-ws', service], {
    encoding: 'utf8',
    timeout: 25000,
  });
  if (r.status !== 0) {
    throw new Error(
      `Не удалось получить ключ из «Связки ключей» (${service}). ` +
        'Нажмите «Разрешить» в системном окне и повторите.'
    );
  }
  const pw = String(r.stdout || '').replace(/\n$/, '');
  if (!pw) throw new Error('Пустой ключ из «Связки ключей»');
  return pw;
}

// macOS: PBKDF2(keychain password, "saltysalt", 1003, 16) → AES-128 key.
function getMacOsCryptKey(service) {
  const pw = macKeychainPassword(service || 'Chrome Safe Storage');
  return crypto.pbkdf2Sync(pw, 'saltysalt', 1003, 16, 'sha1');
}

function getOsCryptKey(userDataRoot, safeStorage) {
  if (IS_MAC) return getMacOsCryptKey(safeStorage);
  const ls = readJson(path.join(userDataRoot, 'Local State'), null);
  const enc = ls?.os_crypt?.encrypted_key;
  if (!enc) throw new Error('Нет ключа os_crypt в Local State');
  const raw = Buffer.from(enc, 'base64');
  if (raw.subarray(0, 5).toString() !== 'DPAPI') {
    throw new Error('Неподдерживаемый формат ключа шифрования');
  }
  return dpapiUnprotect(raw.subarray(5));
}

// macOS Chromium secrets: "v10" + AES-128-CBC, IV = 16 spaces, no auth tag.
function decryptChromiumSecretMac(key, passwordValue) {
  const pv = Buffer.isBuffer(passwordValue) ? passwordValue : Buffer.from(passwordValue || []);
  if (pv.length < 3) return { ok: false, reason: 'short' };
  const prefix = pv.subarray(0, 3).toString('utf8');
  if (prefix === 'v20') return { ok: false, reason: 'v20' };
  if (prefix !== 'v10' && prefix !== 'v11') return { ok: false, reason: 'prefix' };
  try {
    const iv = Buffer.alloc(16, ' ');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const plain = Buffer.concat([decipher.update(pv.subarray(3)), decipher.final()]);
    return { ok: true, password: plain.toString('utf8') };
  } catch {
    return { ok: false, reason: 'decrypt' };
  }
}

function aesGcmDecrypt(key, blob, aad = null) {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob || []);
  if (buf.length < 12 + 16) throw new Error('cipher short');
  const nonce = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const data = buf.subarray(12, buf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  if (aad && aad.length) decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function decryptChromiumSecret(key, passwordValue) {
  const pv = Buffer.isBuffer(passwordValue) ? passwordValue : Buffer.from(passwordValue || []);
  if (pv.length < 3 + 12 + 16) return { ok: false, reason: 'short' };
  const prefix = pv.subarray(0, 3).toString('utf8');
  if (prefix === 'v20') return { ok: false, reason: 'v20' };
  if (prefix !== 'v10' && prefix !== 'v11') return { ok: false, reason: 'prefix' };
  try {
    const plain = aesGcmDecrypt(key, pv.subarray(3)).toString('utf8');
    return { ok: true, password: plain };
  } catch {
    return { ok: false, reason: 'decrypt' };
  }
}

function parseYandexLocalEncryptor(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  const s = String(value || '').trim();
  if (/^\d+(,\d+)*$/.test(s)) {
    return Buffer.from(s.split(',').map((n) => Number(n) & 0xff));
  }
  return Buffer.from(value || []);
}

function unwrapYandexDataKey(masterKey, localEncryptorValue) {
  const blob = parseYandexLocalEncryptor(localEncryptorValue);
  const marker = Buffer.from('v10');
  const idx = blob.indexOf(marker);
  if (idx < 0) throw new Error('Yandex: нет ключа local_encryptor_data');
  const payload = blob.subarray(idx + 3, idx + 3 + 96);
  if (payload.length < 96) throw new Error('Yandex: ключ local_encryptor_data обрезан');
  const plain = aesGcmDecrypt(masterKey, payload, null);
  const sig = Buffer.from([0x08, 0x01, 0x12, 0x20]);
  if (!plain.subarray(0, 4).equals(sig)) throw new Error('Yandex: неверная подпись ключа');
  const dataKey = plain.subarray(4, 36);
  if (dataKey.length < 32) throw new Error('Yandex: короткий data key');
  return dataKey;
}

function yandexPasswordAad(row) {
  return crypto
    .createHash('sha1')
    .update(
      [
        String(row.origin_url || ''),
        String(row.username_element || ''),
        String(row.username_value || ''),
        String(row.password_element || ''),
        String(row.signon_realm || ''),
      ].join('\0')
    )
    .digest();
}

function originFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin;
  } catch {
    return '';
  }
}

function readChromiumPasswords(profilePath, userDataRoot, safeStorage) {
  const file = path.join(profilePath, 'Login Data');
  if (!fs.existsSync(file)) {
    return { items: [], skippedV20: 0, failed: 0 };
  }
  let key;
  try {
    key = getOsCryptKey(userDataRoot, safeStorage);
  } catch (err) {
    return { items: [], skippedV20: 0, failed: 0, error: err.message };
  }
  const { db, tmp } = openSqliteCopy(file);
  try {
    const rows = db
      .prepare(
        `SELECT origin_url, username_value, password_value
         FROM logins
         WHERE blacklisted_by_user = 0 OR blacklisted_by_user IS NULL`
      )
      .all();
    const items = [];
    let skippedV20 = 0;
    let failed = 0;
    for (const row of rows) {
      const origin = originFromUrl(row.origin_url) || originFromUrl(String(row.origin_url || '').replace(/\/$/, ''));
      if (!origin) {
        failed++;
        continue;
      }
      const dec = IS_MAC
        ? decryptChromiumSecretMac(key, row.password_value)
        : decryptChromiumSecret(key, row.password_value);
      if (!dec.ok) {
        if (dec.reason === 'v20') skippedV20++;
        else failed++;
        continue;
      }
      items.push({
        origin,
        username: String(row.username_value || ''),
        password: dec.password,
      });
    }
    return { items, skippedV20, failed };
  } finally {
    try {
      db.close();
    } catch (_) {}
    cleanupTempDb(tmp);
  }
}

function readYandexPasswords(profilePath, userDataRoot, safeStorage) {
  const file = path.join(profilePath, 'Ya Passman Data');
  if (!fs.existsSync(file)) {
    return { items: [], skippedV20: 0, failed: 0 };
  }
  let masterKey;
  try {
    masterKey = getOsCryptKey(userDataRoot, safeStorage);
  } catch (err) {
    return { items: [], skippedV20: 0, failed: 0, error: err.message };
  }
  const { db, tmp } = openSqliteCopy(file);
  try {
    // Master-password protected profiles are not supported yet.
    try {
      const sealed = db
        .prepare(
          `SELECT sealed_key FROM active_keys
           WHERE sealed_key IS NOT NULL AND length(sealed_key) > 0
           LIMIT 1`
        )
        .get();
      if (sealed?.sealed_key) {
        return {
          items: [],
          skippedV20: 0,
          failed: 0,
          error:
            'В Яндекс Браузере включён мастер-пароль — снимите его или экспортируйте пароли вручную',
        };
      }
    } catch (_) {
      /* table may be missing */
    }

    const metaRow = db.prepare(`SELECT value FROM meta WHERE key = 'local_encryptor_data'`).get();
    if (!metaRow?.value) {
      return { items: [], skippedV20: 0, failed: 0, error: 'Yandex: нет local_encryptor_data' };
    }
    let dataKey;
    try {
      dataKey = unwrapYandexDataKey(masterKey, metaRow.value);
    } catch (err) {
      return { items: [], skippedV20: 0, failed: 0, error: err.message };
    }

    const rows = db
      .prepare(
        `SELECT origin_url, username_element, username_value, password_element,
                signon_realm, password_value
         FROM logins
         WHERE blacklisted_by_user = 0 OR blacklisted_by_user IS NULL`
      )
      .all();
    const items = [];
    let failed = 0;
    for (const row of rows) {
      const origin =
        originFromUrl(row.origin_url) ||
        originFromUrl(String(row.signon_realm || '').replace(/\/$/, ''));
      if (!origin) {
        failed++;
        continue;
      }
      try {
        const aad = yandexPasswordAad(row);
        const password = aesGcmDecrypt(dataKey, row.password_value, aad).toString('utf8');
        if (!password) {
          failed++;
          continue;
        }
        items.push({
          origin,
          username: String(row.username_value || ''),
          password,
        });
      } catch {
        failed++;
      }
    }
    return { items, skippedV20: 0, failed };
  } finally {
    try {
      db.close();
    } catch (_) {}
    cleanupTempDb(tmp);
  }
}

function readPasswordsForProfile(profile) {
  const info = profileLoginInfo(profile.path);
  if (info.loginKind === 'yandex') {
    return readYandexPasswords(profile.path, profile.root, profile.safeStorage);
  }
  return readChromiumPasswords(profile.path, profile.root, profile.safeStorage);
}

/** Minimal CSV parser for Chrome password export. */
function parsePasswordCsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.length);
  if (lines.length < 2) return [];
  const parseLine = (line) => {
    const cols = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i++;
          } else q = false;
        } else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') {
        cols.push(cur);
        cur = '';
      } else cur += ch;
    }
    cols.push(cur);
    return cols;
  };
  const header = parseLine(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = {
    url: header.findIndex((h) => h === 'url' || h === 'origin' || h === 'website'),
    username: header.findIndex((h) => h === 'username' || h === 'user' || h === 'login'),
    password: header.findIndex((h) => h === 'password' || h === 'pass'),
  };
  if (idx.url < 0 || idx.password < 0) {
    throw new Error('CSV должен содержать колонки url и password (экспорт Chrome)');
  }
  const items = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseLine(lines[i]);
    const url = cols[idx.url] || '';
    const origin = originFromUrl(url);
    if (!origin) continue;
    items.push({
      origin,
      username: idx.username >= 0 ? cols[idx.username] || '' : '',
      password: cols[idx.password] || '',
    });
  }
  return items;
}

function mergeBookmarks(userDataPath, bookmarks) {
  const prev = browserData.listBookmarks(userDataPath);
  const have = new Set(prev.map((b) => b.url));
  let added = 0;
  for (const b of bookmarks) {
    if (!b.url || have.has(b.url)) continue;
    browserData.addBookmark(userDataPath, { title: b.title, url: b.url });
    have.add(b.url);
    added++;
  }
  return { added, total: browserData.listBookmarks(userDataPath).length };
}

function mergeHistory(userDataPath, entries) {
  // Rebuild with imported + existing, newest first, cap 500
  const existing = browserData.listHistory(userDataPath, 1000);
  const map = new Map();
  for (const h of existing) {
    if (h?.url) map.set(h.url, h);
  }
  let added = 0;
  for (const h of entries) {
    if (!h?.url || !/^https?:\/\//i.test(h.url)) continue;
    if (!map.has(h.url)) added++;
    map.set(h.url, {
      id: map.get(h.url)?.id || randomUUID(),
      title: h.title || h.url,
      url: h.url,
      visitedAt: h.visitedAt || new Date().toISOString(),
    });
  }
  const items = [...map.values()]
    .sort((a, b) => String(b.visitedAt).localeCompare(String(a.visitedAt)))
    .slice(0, 500);
  const file = path.join(userDataPath, 'history.json');
  fs.writeFileSync(file, JSON.stringify({ items }, null, 2), 'utf8');
  return { added, total: items.length };
}

function listVaultItems(userDataPath) {
  const pub = passwordVault.listPasswordsPublic(userDataPath);
  if (Array.isArray(pub)) return pub;
  return Array.isArray(pub?.items) ? pub.items : [];
}

function mergePasswords(userDataPath, items) {
  let added = 0;
  let updated = 0;
  const before = new Set(listVaultItems(userDataPath).map((p) => `${p.origin}\0${p.username}`));
  for (const row of items) {
    if (!row?.origin || !row.password) continue;
    const key = `${row.origin}\0${row.username || ''}`;
    const existed = before.has(key);
    passwordVault.upsertPassword(userDataPath, {
      origin: row.origin,
      username: row.username || '',
      password: row.password,
    });
    if (existed) updated++;
    else {
      added++;
      before.add(key);
    }
  }
  return {
    added,
    updated,
    total: listVaultItems(userDataPath).length,
  };
}

function findProfile(profileId) {
  for (const src of detectSources()) {
    for (const p of src.profiles) {
      if (p.id === profileId) return p;
    }
  }
  return null;
}

/**
 * @param {string} userDataPath
 * @param {{ profileId: string, bookmarks?: boolean, history?: boolean, passwords?: boolean }} opts
 */
function importFromProfile(userDataPath, opts = {}) {
  const profile = findProfile(opts.profileId);
  if (!profile) {
    return { ok: false, error: 'Профиль не найден. Закройте исходный браузер и обновите список.' };
  }

  const wantBm = opts.bookmarks !== false;
  const wantHist = !!opts.history;
  const wantPw = !!opts.passwords;

  const result = {
    ok: true,
    browserName: profile.browserName,
    profileName: profile.profileName,
    bookmarks: null,
    history: null,
    passwords: null,
    warnings: [],
  };

  if (wantBm) {
    if (!profile.hasBookmarks) result.warnings.push('Файл закладок не найден');
    else {
      const list = readChromiumBookmarks(profile.path);
      result.bookmarks = mergeBookmarks(userDataPath, list);
    }
  }

  if (wantHist) {
    if (!profile.hasHistory) result.warnings.push('Файл истории не найден');
    else {
      try {
        const list = readChromiumHistory(profile.path, 500);
        result.history = mergeHistory(userDataPath, list);
      } catch (err) {
        result.warnings.push(
          `История: ${err.message || err}. Закройте ${profile.browserName} и повторите.`
        );
      }
    }
  }

  if (wantPw) {
    if (passwordVault.status(userDataPath).hasMaster && !passwordVault.isUnlocked(userDataPath)) {
      result.warnings.push('Хранилище паролей заблокировано — разблокируйте мастер-пароль');
      result.passwords = { added: 0, updated: 0, total: 0, skippedV20: 0, failed: 0 };
    } else if (!profile.hasLogins && !profileLoginInfo(profile.path).hasLogins) {
      result.warnings.push('Файл паролей не найден');
    } else {
      try {
        const raw = readPasswordsForProfile(profile);
        if (raw.error) result.warnings.push(`Пароли: ${raw.error}`);
        const merged = mergePasswords(userDataPath, raw.items || []);
        result.passwords = {
          ...merged,
          skippedV20: raw.skippedV20 || 0,
          failed: raw.failed || 0,
        };
        if (raw.skippedV20 > 0) {
          result.warnings.push(
            `${raw.skippedV20} паролей в новом шифровании Chrome (v20) — экспортируйте CSV в Chrome и импортируйте файл ниже`
          );
        }
      } catch (err) {
        result.warnings.push(
          `Пароли: ${err.message || err}. Закройте ${profile.browserName} и повторите.`
        );
      }
    }
  }

  return result;
}

function importPasswordsCsv(userDataPath, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: 'Файл не найден' };
  }
  if (passwordVault.status(userDataPath).hasMaster && !passwordVault.isUnlocked(userDataPath)) {
    return { ok: false, error: 'Сначала разблокируйте мастер-пароль' };
  }
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const items = parsePasswordCsv(text);
    const merged = mergePasswords(userDataPath, items);
    return { ok: true, passwords: merged, count: items.length };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

module.exports = {
  detectSources,
  importFromProfile,
  importPasswordsCsv,
  parsePasswordCsv,
};
