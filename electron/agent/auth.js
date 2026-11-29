'use strict';

const fs = require('fs');
const path = require('path');
const secretStore = require('../secret-store');

function tokenFile(userDataPath) {
  return path.join(userDataPath, 'schai-auth.bin');
}

function saveTokens(userDataPath, tokens) {
  const payload = JSON.stringify(tokens);
  if (!secretStore.isEncryptionAvailable()) {
    throw new Error('Защищённое хранилище недоступно; токены не сохранены');
  }
  fs.writeFileSync(tokenFile(userDataPath), secretStore.encryptString(userDataPath, payload));
  const plain = tokenFile(userDataPath) + '.json';
  if (fs.existsSync(plain)) fs.unlinkSync(plain);
}

function loadTokens(userDataPath) {
  try {
    const enc = tokenFile(userDataPath);
    if (fs.existsSync(enc)) {
      try {
        const raw = fs.readFileSync(enc);
        const tokens = JSON.parse(secretStore.decryptString(userDataPath, raw));
        if (process.platform === 'darwin' && !secretStore.isLocalBlob(raw)) {
          try {
            saveTokens(userDataPath, tokens);
          } catch (_) {
            /* next save will rewrite */
          }
        }
        return tokens;
      } catch (_) {
        return null;
      }
    }
    const plain = enc + '.json';
    if (fs.existsSync(plain)) {
      const tokens = JSON.parse(fs.readFileSync(plain, 'utf8'));
      try {
        saveTokens(userDataPath, tokens);
      } catch (_) {
        /* keep reading plaintext if encryption is not needed yet */
      }
      return tokens;
    }
  } catch (_) {
    /* empty */
  }
  return null;
}

function clearTokens(userDataPath) {
  for (const p of [tokenFile(userDataPath), tokenFile(userDataPath) + '.json']) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) {
      /* ignore */
    }
  }
}

async function refreshAccessToken(_apiUrl, refreshToken) {
  const { supabaseRefresh } = require('./schai-api');
  return supabaseRefresh(refreshToken);
}

function authHeaders(config, tokens) {
  const headers = { 'Content-Type': 'application/json' };
  const bearer = tokens?.access_token || config.apiKey;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const apiKey = tokens?.api_key || null;
  if (apiKey) headers['X-API-Key'] = apiKey;
  return headers;
}

module.exports = {
  saveTokens,
  loadTokens,
  clearTokens,
  refreshAccessToken,
  authHeaders,
};
