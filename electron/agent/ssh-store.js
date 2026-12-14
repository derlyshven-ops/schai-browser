'use strict';

const fs = require('fs');
const path = require('path');
const secretStore = require('../secret-store');

function storePath(userDataPath) {
  return path.join(userDataPath, 'ssh-hosts.bin');
}

function loadHosts(userDataPath) {
  try {
    const p = storePath(userDataPath);
    if (fs.existsSync(p)) {
      try {
        const raw = fs.readFileSync(p);
        const data = JSON.parse(secretStore.decryptString(userDataPath, raw));
        if (process.platform === 'darwin' && !secretStore.isLocalBlob(raw)) {
          try {
            saveHosts(userDataPath, data);
          } catch (_) {
            /* next save will rewrite */
          }
        }
        return data;
      } catch (_) {
        return { hosts: [] };
      }
    }
    const plain = path.join(userDataPath, 'ssh-hosts.json');
    if (fs.existsSync(plain)) {
      const data = JSON.parse(fs.readFileSync(plain, 'utf8'));
      try {
        saveHosts(userDataPath, data);
      } catch (_) {
        /* plaintext fallback until the user stores a secret */
      }
      return data;
    }
  } catch (_) {
    /* empty */
  }
  return { hosts: [] };
}

function saveHosts(userDataPath, data) {
  const payload = JSON.stringify(data);
  if (!secretStore.isEncryptionAvailable()) {
    throw new Error('Защищённое хранилище недоступно; SSH-секреты не сохранены');
  }
  fs.writeFileSync(storePath(userDataPath), secretStore.encryptString(userDataPath, payload));
  const plain = path.join(userDataPath, 'ssh-hosts.json');
  if (fs.existsSync(plain)) fs.unlinkSync(plain);
}

/**
 * Адрес так, как его вводят люди: «root@45.12.18.136 », «ssh root@host -p 2222», «host:2222».
 * 17.10.2026: владелец ввёл «root@45.12.18.136 » в поле адреса — Schai искал хост с таким именем и молча не подключался.
 */
function normalizeHostFields(host) {
  const out = { ...host };
  let addr = String(out.host || '').trim().replace(/^ssh\s+/i, '');
  const portFlag = /\s-p\s*(\d{1,5})\b/.exec(addr);
  if (portFlag) {
    out.port = Number(portFlag[1]);
    if (!out.port) throw Error('Неверный порт SSH');
    addr = addr.replace(portFlag[0], ' ').trim();
  }
  addr = addr.split(/\s+/)[0] || '';
  addr = addr.replace(/^ssh:\/\//i, '').replace(/\/+$/, '');
  const at = addr.lastIndexOf('@');
  if (at > 0) {
    // Пользователь из адреса важнее поля «user»: так человек и подключается в терминале.
    out.username = addr.slice(0, at);
    addr = addr.slice(at + 1);
  }
  const hostPort = /^([^:\[\]]+):(\d{1,5})$/.exec(addr);
  if (hostPort) {
    addr = hostPort[1];
    out.port = Number(hostPort[2]);
    if (!out.port) throw Error('Неверный порт SSH');
  }
  out.host = addr;
  out.username = String(out.username || '').trim();
  out.port = Number(out.port ?? 22);
  return out;
}

function upsertHost(userDataPath, rawHost) {
  const host = normalizeHostFields(rawHost || {});
  if (!host.host || !host.username || /[\s/\0]/.test(host.username) || /[\s/@\0]/.test(host.host)) {
    throw Error('Укажите адрес сервера и пользователя SSH');
  }
  if (!Number.isInteger(host.port) || host.port > 65535 || host.port < 1) {
    throw Error('Порт SSH должен быть от 1 до 65535');
  }
  if (!host.password && !host.privateKey) throw Error('Укажите пароль SSH или путь к ключу');
  const data = loadHosts(userDataPath);
  const id = host.id || `${host.host}:${host.port || 22}:${host.username}`;
  const next = {
    id,
    name: host.name || host.host,
    host: host.host,
    port: Number(host.port || 22),
    username: host.username,
    password: host.password || '',
    privateKey: host.privateKey || '',
    passphrase: host.passphrase || '',
  };
  const idx = data.hosts.findIndex((h) => h.id === id);
  if (idx >= 0) data.hosts[idx] = { ...data.hosts[idx], ...next };
  else data.hosts.push(next);
  saveHosts(userDataPath, data);
  return publicHost(next);
}

function publicHost(h) {
  return {
    id: h.id,
    name: h.name,
    host: h.host,
    port: h.port,
    username: h.username,
    hasPassword: !!h.password,
    hasKey: !!h.privateKey,
  };
}

function listHostsPublic(userDataPath) {
  return loadHosts(userDataPath).hosts.map(publicHost);
}

function getHost(userDataPath, idOrHost) {
  const data = loadHosts(userDataPath);
  const found =
    data.hosts.find((h) => h.id === idOrHost) ||
    data.hosts.find((h) => h.host === idOrHost) ||
    data.hosts.find((h) => h.name === idOrHost) ||
    null;
  // Старые записи с «root@host » в адресе тоже подключаются.
  return found ? { ...found, ...normalizeHostFields(found) } : null;
}

function removeHost(userDataPath, id) {
  const data = loadHosts(userDataPath);
  data.hosts = data.hosts.filter((h) => h.id !== id);
  saveHosts(userDataPath, data);
}

module.exports = {
  loadHosts,
  saveHosts,
  upsertHost,
  listHostsPublic,
  getHost,
  removeHost,
  normalizeHostFields,
};
