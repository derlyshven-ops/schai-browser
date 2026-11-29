'use strict';

/**
 * Public schai.ru Firebase messagingSenderId (from frontend JS).
 * Not a Google Chrome API key and not a Firebase server key.
 */
const path = require('path');
const fs = require('fs');

const GCM_SENDER_ID = '651636101369';
const HELPER_NAME = 'Schai GCM Sender';

function isGcmHelperExtension(ext) {
  const name = String(ext?.name || '');
  const p = String(ext?.path || '');
  return name === HELPER_NAME || /gcm-helper/i.test(p);
}

function sourceHelperDir() {
  return path.join(__dirname, '..', 'resources', 'gcm-helper');
}

function ensureHelperDir(userDataPath) {
  const dest = path.join(userDataPath, 'gcm-helper');
  fs.mkdirSync(dest, { recursive: true });
  const src = sourceHelperDir();
  for (const name of ['manifest.json', 'sw.js']) {
    const from = path.join(src, name);
    if (fs.existsSync(from)) {
      fs.copyFileSync(from, path.join(dest, name));
    }
  }
  return dest;
}

async function loadGcmSender(ses, userDataPath) {
  if (!ses) return { ok: false, error: 'no-session' };
  const api = ses.extensions || ses;
  const existing = (api.getAllExtensions?.() || []).find(isGcmHelperExtension);
  if (existing) return { ok: true, id: existing.id, reused: true, senderId: GCM_SENDER_ID };
  const dir = ensureHelperDir(userDataPath);
  if (!api.loadExtension) return { ok: false, error: 'no-loadExtension' };
  try {
    const loaded = await api.loadExtension(dir, { allowFileAccess: false });
    return { ok: true, id: loaded?.id || '', senderId: GCM_SENDER_ID };
  } catch (err) {
    return { ok: false, error: err.message || String(err), senderId: GCM_SENDER_ID };
  }
}

module.exports = {
  GCM_SENDER_ID,
  HELPER_NAME,
  isGcmHelperExtension,
  loadGcmSender,
};
