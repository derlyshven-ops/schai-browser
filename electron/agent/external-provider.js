'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const secretStore = require('../secret-store');
const { chatCompletion } = require('./streaming');
const { normalizeFormat, setEndpoint, chatByFormat } = require('./provider-adapters');
const { readNativeCalls, nativeAssistantMessage } = require('./native-tool-calls');

const MODEL_ID = 'external-api';
const externalModel = { id: MODEL_ID, label: 'Свой API', kind: 'external', modality: 'text' };

function providerPath(userDataPath) {
  return path.join(userDataPath, 'external-provider.bin');
}

const MAX_PROVIDERS = 20;

function readStore(userDataPath) {
  let blob;
  try {
    blob = fs.readFileSync(providerPath(userDataPath));
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, activeId: null, providers: [] };
    throw err;
  }
  const data = JSON.parse(secretStore.decryptString(userDataPath, blob));
  if (data.version === 1 && Array.isArray(data.providers)) return data;
  if (typeof data.url === 'string' && typeof data.model === 'string') {
    return { version: 1, activeId: 'legacy', providers: [{ ...data, id: 'legacy', name: data.model }] };
  }
  throw new Error('Не удалось прочитать сохранённые подключения.');
}

function writeStore(userDataPath, store) {
  const file = providerPath(userDataPath);
  const temp = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, secretStore.encryptString(userDataPath, JSON.stringify(store)), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function getExternalProviderSettings(userDataPath) {
  try {
    const { activeId, providers } = readStore(userDataPath);
    const active = providers.find((provider) => provider.id === activeId) || null;
    return { active: publicProvider(active), providers: providers.map(publicProvider) };
  } catch (_) {
    return { active: null, providers: [] };
  }
}

function loadExternalProvider(userDataPath) {
  try {
    const { activeId, providers } = readStore(userDataPath);
    return providers.find((provider) => provider.id === activeId) || null;
  } catch (_) {
    return null;
  }
}

function normalizeProvider({ url, model, apiKey, toolProtocol, apiFormat }, previous) {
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
  const format = normalizeFormat(apiFormat ?? previous?.apiFormat);
  setEndpoint(base, format);
  const modelId = String(model || '').trim();
  const key = String(apiKey || '').trim() || (base.href === previous?.url ? previous.apiKey : '');
  if (!modelId || modelId.length > 300) throw new Error('Укажите идентификатор модели');
  if ((!key && !loopback) || /\s/.test(key) || key.length > 4096) throw new Error('Укажите API-ключ провайдера');
  return { url: base.href, model: modelId, apiKey: key, apiFormat: format, toolProtocol: (toolProtocol ?? previous?.toolProtocol) === 'native' ? 'native' : 'text' };
}

async function chatExternal(provider, { messages, tools, stream = true, onDelta, onActivity, signal }) {
  const { url, model, apiKey } = provider;
  const request = async (endpoint, options) => {
    let res;
    try {
      res = await fetch(endpoint, { ...options, redirect: 'error', credentials: 'omit' });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new Error('Внешний API недоступен. Проверьте URL и подключение.');
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      const detail = {
        400: 'Проверьте формат API и настройки модели.',
        401: 'Ключ отклонён провайдером.',
        403: 'У ключа нет доступа к модели.',
        404: 'Проверьте адрес API и название модели.',
        429: 'Проверьте лимит или баланс у провайдера.',
      }[res.status] || 'Повторите позже или проверьте статус провайдера.';
      throw new Error(`Внешний API вернул HTTP ${res.status}. ${detail}`);
    }
    return res;
  };
  const format = normalizeFormat(provider.apiFormat);
  if (format !== 'chat-completions') {
    return chatByFormat({ format, request, endpoint: url, apiKey, model, messages, tools, signal, onDelta });
  }
  return chatCompletion({
    endpoint: url,
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: { model, messages, ...(tools?.length ? { tools } : {}) },
    stream,
    onDelta,
    onActivity,
    signal,
    request,
  });
}

async function testAndSaveExternalProvider(userDataPath, form) {
  const before = readStore(userDataPath);
  const editingId = form.id === 'new' ? null : form.id || before.activeId;
  const previous = before.providers.find((provider) => provider.id === editingId);
  if (editingId && !previous) throw new Error('Это подключение уже удалено.');
  const connection = normalizeProvider(form, previous);
  const name = String(form.name || '').trim().slice(0, 80) || connection.model;
  const native = connection.toolProtocol === 'native';
  const probe = {
    type: 'function',
    function: {
      name: 'connection_check',
      description: 'Check this API connection.',
      parameters: { type: 'object', properties: {} },
    },
  };
  const signal = AbortSignal.timeout(30_000);
  const messages = [{ role: 'user', content: native ? 'Call the connection_check function once, then reply OK.' : 'Reply with OK.' }];
  const reply = await chatExternal(connection, { messages, tools: native ? [probe] : undefined, signal });
  if (native) {
    const calls = readNativeCalls(reply);
    const [call] = calls;
    if (calls.length !== 1 || call.name !== 'connection_check' || call.invalidArgs) {
      throw new Error('Модель не вернула нативный вызов. Попробуйте текстовый режим инструментов.');
    }
    const followup = await chatExternal(connection, {
      messages: [...messages, nativeAssistantMessage(reply, calls), { role: 'tool', tool_call_id: call.native.id, content: 'OK' }],
      tools: [probe],
      signal,
    });
    if (!followup?.content?.trim() || followup.tool_calls?.length) throw new Error('Модель не обработала результат инструмента.');
  } else if (!reply?.content?.trim()) {
    throw new Error('Модель вернула пустой ответ');
  }

  const current = readStore(userDataPath);
  const index = current.providers.findIndex((provider) => provider.id === editingId);
  if (previous && (index === -1 || JSON.stringify(current.providers[index]) !== JSON.stringify(previous))) {
    throw new Error('Подключение изменилось во время проверки. Откройте настройки заново.');
  }
  if (index === -1 && current.providers.length >= MAX_PROVIDERS) throw new Error('Можно сохранить до 20 подключений.');
  const provider = { ...connection, id: previous?.id || randomUUID(), name };
  if (index >= 0) current.providers[index] = provider;
  else current.providers.push(provider);
  current.activeId = provider.id;
  writeStore(userDataPath, current);
  return publicProvider(provider);
}

function changeExternalProvider(userDataPath, { id, action }) {
  const store = readStore(userDataPath);
  if (!store.providers.some((provider) => provider.id === id)) throw new Error('Подключение не найдено.');
  if (action === 'select') store.activeId = id;
  else if (action === 'remove') {
    store.providers = store.providers.filter((provider) => provider.id !== id);
    if (store.activeId === id) store.activeId = store.providers[0]?.id || null;
  } else throw new Error('Неизвестное действие с подключением.');
  writeStore(userDataPath, store);
  return getExternalProviderSettings(userDataPath);
}

function publicProvider(provider) {
  if (!provider) return null;
  const { id, name, url, model, apiKey } = provider;
  return { id, name, url, model, hasKey: Boolean(apiKey), apiFormat: normalizeFormat(provider.apiFormat), toolProtocol: provider.toolProtocol === 'native' ? 'native' : 'text' };
}

module.exports = {
  MODEL_ID,
  externalModel,
  loadExternalProvider,
  getExternalProviderSettings,
  testAndSaveExternalProvider,
  changeExternalProvider,
  chatExternal,
};
