'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dialog, BrowserWindow } = require('electron');

function storePath(userDataPath) {
  return path.join(userDataPath, 'ssh-known-hosts.json');
}

function loadKnownHosts(userDataPath) {
  try {
    if (fs.existsSync(storePath(userDataPath))) {
      return JSON.parse(fs.readFileSync(storePath(userDataPath), 'utf8'));
    }
  } catch (_) {
    /* empty */
  }
  return { hosts: {} };
}

function saveKnownHosts(userDataPath, data) {
  fs.writeFileSync(storePath(userDataPath), JSON.stringify(data, null, 2), 'utf8');
}

function hostKeyId(host, port) {
  return `${String(host || '').toLowerCase()}:${Number(port) || 22}`;
}

function fingerprintFromKey(keyBuf) {
  return crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf))
    .digest('hex');
}

function normalizeFingerprint(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^sha256:/i, '')
    .replace(/:/g, '');
}

async function verifyOrPromptHostKey({
  userDataPath,
  host,
  port,
  key,
  keyHash,
  win,
  noPrompt = false,
} = {}) {
  if (!userDataPath || !host) {
    throw new Error('SSH host key verification failed: incomplete data');
  }
  const fp = normalizeFingerprint(keyHash || (key ? fingerprintFromKey(key) : ''));
  if (!/^[a-f0-9]{64}$/.test(fp)) {
    throw new Error('SSH host key verification failed: invalid fingerprint');
  }

  const id = hostKeyId(host, port);
  const data = loadKnownHosts(userDataPath);
  const prev = data.hosts[id];
  if (prev?.fingerprint === fp) return true;
  // Фоновая проверка кружка «подключён» не всплывает окном — ждёт, пока человек нажмёт «Проверить».
  if (noPrompt) return false;

  const parent = win || BrowserWindow.getFocusedWindow();
  const changed = !!prev?.fingerprint;
  const result = await dialog.showMessageBox(parent, {
    type: changed ? 'error' : 'warning',
    buttons: ['Отклонить', 'Доверять этому ключу'],
    defaultId: 0,
    cancelId: 0,
    title: changed ? 'SSH: ключ сервера изменился' : 'SSH: новый сервер',
    message: changed
      ? `Ключ сервера ${host}:${port || 22} изменился — возможен MITM`
      : `Новый SSH-сервер ${host}:${port || 22}`,
    detail:
      `SHA256 fingerprint:\n${fp}` +
      (changed && prev.fingerprint ? `\n\nБыло:\n${prev.fingerprint}` : '') +
      '\n\nДоверяйте ключ только если вы уверены, что это ваш сервер.',
    noLink: true,
  });
  if (result.response !== 1) return false;

  data.hosts[id] = {
    fingerprint: fp,
    trustedAt: new Date().toISOString(),
    replaced: changed,
  };
  saveKnownHosts(userDataPath, data);
  return true;
}

module.exports = {
  verifyOrPromptHostKey,
  fingerprintFromKey,
  loadKnownHosts,
  hostKeyId,
};
