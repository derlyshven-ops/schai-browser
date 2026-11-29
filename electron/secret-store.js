'use strict';

/**
 * App-secret encryption.
 *
 * Windows: Electron safeStorage (DPAPI) — no prompt.
 * macOS: AES-256-GCM with a key file in userData (`schai-local.key`).
 * Ad-hoc codesign changes the binary identity every build, so Keychain ACL
 * cannot remember «Always Allow» — do not use safeStorage for new writes.
 *
 * Pre-0.45.37 blobs were Keychain-wrapped. One launch may skip
 * `--use-mock-keychain`, decrypt those files, and rewrite them as SCH1.
 * After that Chromium stays on the mock keychain again.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAGIC = Buffer.from('SCH1');
const KEY_FILE = 'schai-local.key';
const KEY_LEN = 32;
const IV_LEN = 12;
const TAG_LEN = 16;
const LEGACY_SECRET_FILES = [
  'passwords.bin',
  'passwords.vault',
  'schai-auth.bin',
  'ssh-hosts.bin',
];

function usesOsSafeStorage() {
  return process.platform !== 'darwin';
}

function keyFilePath(userDataPath) {
  return path.join(userDataPath, KEY_FILE);
}

function loadOrCreateKey(userDataPath) {
  const p = keyFilePath(userDataPath);
  try {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p);
      if (raw.length === KEY_LEN) return raw;
    }
  } catch (_) {
    /* recreate */
  }
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const key = crypto.randomBytes(KEY_LEN);
  try {
    const fd = fs.openSync(p, 'wx', 0o600);
    try {
      fs.writeSync(fd, key);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const raw = fs.readFileSync(p);
      if (raw.length === KEY_LEN) return raw;
    }
    throw err;
  }
  try {
    fs.chmodSync(p, 0o600);
  } catch (_) {
    /* windows */
  }
  return key;
}

function isLocalBlob(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || []);
  return (
    buf.length >= MAGIC.length + IV_LEN + TAG_LEN && buf.subarray(0, MAGIC.length).equals(MAGIC)
  );
}

function localEncrypt(userDataPath, plaintext) {
  const key = loadOrCreateKey(userDataPath);
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, enc]);
}

function localDecrypt(userDataPath, raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (!isLocalBlob(buf)) throw new Error('not a local secret blob');
  const key = loadOrCreateKey(userDataPath);
  let off = MAGIC.length;
  const iv = buf.subarray(off, off + IV_LEN);
  off += IV_LEN;
  const tag = buf.subarray(off, off + TAG_LEN);
  off += TAG_LEN;
  const data = buf.subarray(off);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function osSafeStorage() {
  const { safeStorage } = require('electron');
  return safeStorage;
}

function isEncryptionAvailable() {
  if (!usesOsSafeStorage()) return true;
  try {
    const ss = osSafeStorage();
    return !!(ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function encryptString(userDataPath, plaintext) {
  if (usesOsSafeStorage()) {
    const ss = osSafeStorage();
    if (ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable()) {
      return ss.encryptString(String(plaintext));
    }
  }
  return localEncrypt(userDataPath, plaintext);
}

function decryptLegacyDarwin(buf) {
  try {
    const ss = osSafeStorage();
    if (
      ss &&
      typeof ss.isEncryptionAvailable === 'function' &&
      ss.isEncryptionAvailable() &&
      typeof ss.decryptString === 'function'
    ) {
      return ss.decryptString(buf);
    }
  } catch (_) {
    /* mock keychain / denied ACL / no Electron */
  }
  throw new Error('legacy macos keychain blob; skipped to avoid prompt');
}

function decryptString(userDataPath, raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || []);
  if (isLocalBlob(buf)) return localDecrypt(userDataPath, buf);
  if (!usesOsSafeStorage()) return decryptLegacyDarwin(buf);
  const ss = osSafeStorage();
  if (!ss || typeof ss.isEncryptionAvailable !== 'function' || !ss.isEncryptionAvailable()) {
    throw new Error('os crypto unavailable');
  }
  return ss.decryptString(buf);
}

function userDataCandidates(appLike) {
  const out = [];
  try {
    if (appLike && typeof appLike.setName === 'function') appLike.setName('Schai');
  } catch (_) {
    /* ignore */
  }
  let fromApp = '';
  try {
    if (appLike && typeof appLike.getPath === 'function') fromApp = appLike.getPath('userData') || '';
  } catch (_) {
    /* ignore */
  }
  if (fromApp) out.push(fromApp);
  if (process.platform === 'darwin' && process.env.HOME) {
    const schai = path.join(process.env.HOME, 'Library', 'Application Support', 'Schai');
    const pkg = path.join(process.env.HOME, 'Library', 'Application Support', 'schai-desktop');
    if (!fromApp || fromApp === schai || fromApp === pkg) {
      out.push(schai, pkg);
    }
  }
  return [...new Set(out.filter(Boolean))];
}

function hasLegacyKeychainBlobs(userDataPath) {
  if (!userDataPath || process.platform !== 'darwin') return false;
  for (const name of LEGACY_SECRET_FILES) {
    const file = path.join(userDataPath, name);
    try {
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file);
      if (raw.length && !isLocalBlob(raw)) return true;
    } catch (_) {
      /* unreadable */
    }
  }
  return false;
}

function rewriteLocal(userDataPath, filePath) {
  const raw = fs.readFileSync(filePath);
  if (isLocalBlob(raw)) return false;
  const plain = decryptString(userDataPath, raw);
  fs.writeFileSync(filePath, encryptString(userDataPath, plain));
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (_) {
    /* windows */
  }
  return true;
}

function migrateLegacyKeychainFiles(userDataPath) {
  const migrated = [];
  if (!userDataPath || process.platform !== 'darwin') return migrated;
  for (const name of LEGACY_SECRET_FILES) {
    const file = path.join(userDataPath, name);
    try {
      if (!fs.existsSync(file)) continue;
      if (rewriteLocal(userDataPath, file)) migrated.push(name);
    } catch (_) {
      /* leave the Keychain blob; next launch can retry */
    }
  }
  return migrated;
}

module.exports = {
  usesOsSafeStorage,
  isLocalBlob,
  isEncryptionAvailable,
  encryptString,
  decryptString,
  userDataCandidates,
  hasLegacyKeychainBlobs,
  migrateLegacyKeychainFiles,
  LEGACY_SECRET_FILES,
};
