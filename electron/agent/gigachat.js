'use strict';

const { loadRussianCaBundle } = require('../trusted-certificates');
const https = require('node:https');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');

const OAUTH = 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth';
const CHAT = 'https://api.giga.chat/v1/chat/completions';
const scopes = ['GIGACHAT_API_PERS', 'GIGACHAT_API_B2B', 'GIGACHAT_API_CORP'];
const tokens = new WeakMap();

// https://developers.sber.ru/docs/ru/gigachat/certificates
// Limit the additional CA to these two endpoints. Never follow redirects or change global TLS settings.
function request(endpoint, { headers, body, signal }) {
  if (endpoint !== CHAT && endpoint !== OAUTH) throw new Error('Недопустимый адрес GigaChat.');
  return new Promise((resolve, reject) => {
    const req = https.request(endpoint, {
      method: 'POST', agent: false, signal, headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      ca: loadRussianCaBundle().root.toString(),
    }, res => {
      resolve(new Response([204, 205, 304].includes(res.statusCode) ? null : Readable.toWeb(res), {
        status: res.statusCode, headers: { 'Content-Type': res.headers['content-type'] || 'application/json' },
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function authorize(provider, signal, send) {
  const cached = tokens.get(provider);
  if (cached && cached.expires > Date.now() + 60000) return cached.token;
  const res = await send(OAUTH, {
    method: 'POST', signal,
    headers: {
      Authorization: 'Basic ' + provider.apiKey, RqUID: randomUUID(),
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
    },
    body: new URLSearchParams({ scope: provider.scope }).toString(),
  });
  const { access_token: token, expires_at: expiry } = await res.json().catch(() => ({}));
  const expires = Number(expiry) * (Number(expiry) < 1e11 ? 1000 : 1);
  if (typeof token !== 'string' || !token || /\s/.test(token) || !Number.isFinite(expires) || expires <= Date.now()) {
    throw new Error('GigaChat не вернул действующий токен. Проверьте ключ авторизации и тип доступа.');
  }
  tokens.set(provider, { token, expires });
  return token;
}

module.exports = { CHAT, scopes, request, authorize, forget: provider => tokens.delete(provider) };
