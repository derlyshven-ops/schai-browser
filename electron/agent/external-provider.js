'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const secretStore = require('../secret-store');
const { chatCompletion } = require('./streaming');

const MODEL_ID = 'external-api';
const externalModel = { id: MODEL_ID, label: 'Свой API', kind: 'external', modality: 'text' };

function providerPath(userDataPath) {
  return path.join(userDataPath, 'external-provider.bin');
}

function loadExternalProvider(userDataPath) {
  try {
    const blob = fs.readFileSync(providerPath(userDataPath));
    return JSON.parse(secretStore.decryptString(userDataPath, blob));
  } catch (_) {
    return null;
  }
}

function normalizeProvider({ url, model, apiKey }, previous) {
  let base;
  try {
    base = new URL(String(url || '').trim());
  } catch (_) {
    throw new Error('Введите URL API, например https://api.deepseek.com или https://api.openai.com/v1');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) ||
      base.username || base.password || base.search || base.hash) {
    throw new Error('Используйте HTTPS без логина и параметров. Для локального API разрешён HTTP.');
  }
  base.pathname = base.pathname.replace(/\/+$/, '');
  if (!base.pathname.endsWith('/chat/completions')) base.pathname += '/chat/completions';
  const modelId = String(model || '').trim();
  const key = String(apiKey || '').trim() || (base.href === previous?.url ? previous.apiKey : '');
  if (!modelId || modelId.length > 300) throw new Error('Укажите идентификатор модели');
  if ((!key && !loopback) || /\s/.test(key) || key.length > 4096) throw new Error('Укажите API-ключ провайдера');
  return { url: base.href, model: modelId, apiKey: key };
}

async function chatExternal(provider, { messages, stream = true, onDelta, signal }) {
  const { url, model, apiKey } = provider;
  return chatCompletion({
    endpoint: url,
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: { model, messages },
    stream,
    onDelta,
    signal,
    request: async (endpoint, options) => {
      let res;
      try {
        res = await fetch(endpoint, { ...options, redirect: 'error', credentials: 'omit' });
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new Error('Внешний API недоступен. Проверьте URL и подключение.');
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Внешний API вернул HTTP ${res.status}. Проверьте ключ, модель и баланс у провайдера.`);
      }
      return res;
    },
  });
}

async function testAndSaveExternalProvider(userDataPath, form) {
  const provider = normalizeProvider(form, loadExternalProvider(userDataPath));
  const reply = await chatExternal(provider, {
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    signal: AbortSignal.timeout(20_000),
  });
  if (!reply?.content?.trim()) throw new Error('Модель вернула пустой ответ');
  const file = providerPath(userDataPath);
  const temp = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, secretStore.encryptString(userDataPath, JSON.stringify(provider)), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return publicProvider(provider);
}

function publicProvider(provider) {
  return provider ? { url: provider.url, model: provider.model, hasKey: Boolean(provider.apiKey) } : null;
}

module.exports = { MODEL_ID, externalModel, loadExternalProvider, publicProvider, testAndSaveExternalProvider, chatExternal };
