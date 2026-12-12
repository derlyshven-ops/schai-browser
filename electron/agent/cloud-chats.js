'use strict';

// Same chat IDs and idempotency keys as Schai GPT on the web. Never upload
// a transcript wholesale: only explicit turns in the Schai.ru view enter the outbox.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { encryptString, decryptString } = require('../secret-store');
const { schaiFetch } = require('./http-fetch');

function accountTag(owner) {
  return createHash('sha256').update(owner).digest('hex').slice(0, 32);
}

function baseKey(m) {
  return [m.role, m.content || '', [m.imageUrl, m.videoUrl, m.audioUrl].join('|')].join('\x01');
}

function sequence(key, index) {
  const sig = key + '\x01' + index;
  function fnv(seed) {
    let h = seed;
    for (let i = 0; i < sig.length; i++) h = Math.imul(h ^ sig.charCodeAt(i), 0x01000193);
    return h >>> 0;
  }
  return fnv(0x811c9dc5) * 65536 + (fnv(0x7a3c59b1) & 65535);
}

function makeRow(previous, role, text) {
  const content = String(text || '');
  if (!['user', 'assistant'].includes(role) || !content.trim() || content.length > 20000) {
    throw new Error('Синхронизация поддерживает текст до 20 000 символов за сообщение.');
  }
  const key = baseKey({ role, content });
  const used = new Set(previous.map(m => m.seq));
  let occurrence = previous.filter(m => baseKey(m) === key).length;
  while (used.has(sequence(key, occurrence))) occurrence++;
  return { role, content, seq: sequence(key, occurrence) };
}

function createCloudChats({ dir, currentOwner, freshSession, request = schaiFetch }) {
  let flushing = null;

  function check(tag) {
    const owner = currentOwner();
    if (!owner || (tag && accountTag(owner) !== tag)) throw new Error('Войдите в тот же аккаунт Schai.ru и заново откройте чат.');
    return accountTag(owner);
  }

  async function api(tag, route, body) {
    check(tag);
    const session = await freshSession();
    if (!session?.accessToken || !session.userId || accountTag(session.userId) !== tag) {
      throw new Error('Войдите в тот же аккаунт Schai.ru.');
    }
    check(tag);
    const res = await request('https://schai.ru/api/gpt/' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + session.accessToken, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify({ ...body, ownerUserId: session.userId }) } : {}),
      signal: AbortSignal.timeout(12000),
    }, { retries: 0 });
    if (!res.ok) throw new Error('Schai.ru · HTTP ' + res.status);
    const result = await res.json();
    check(tag);
    if (result.ok !== true) throw new Error('Schai.ru не подтвердил синхронизацию.');
    return result;
  }

  const queuePath = tag => path.join(dir, 'gpt-outbox-' + tag + '.bin');
  function read(tag) {
    check(tag);
    const file = queuePath(tag);
    if (!fs.existsSync(file)) return [];
    return JSON.parse(decryptString(dir, fs.readFileSync(file)));
  }
  function write(tag, entries) {
    check(tag);
    const file = queuePath(tag);
    if (!entries.length) return fs.rmSync(file, { force: true });
    const tmp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, encryptString(dir, JSON.stringify(entries)), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  async function drain(tag) {
    while (true) {
      const entries = read(tag);
      if (!entries.length) return;
      const { chatId } = entries[0];
      const batch = entries.filter(e => e.chatId === chatId).slice(0, 200);
      const result = await api(tag, 'history', { chatId, messages: batch.map(e => e.row) });
      if (result.saved !== batch.length) throw new Error('Ожидается подтверждение Schai.ru.');
      const sent = new Set(batch.map(e => e.id));
      write(tag, read(tag).filter(e => !sent.has(e.id)));
    }
  }
  async function flush(tag) {
    check(tag);
    if (flushing) await flushing.catch(() => {});
    if (!read(tag).length) return;
    if (flushing) return flush(tag);
    flushing = drain(tag).finally(() => { flushing = null; });
    return flushing;
  }

  function valid(id) { return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id); }

  async function list(expected) {
    const tag = check(expected);
    await flush(tag);
    const data = await api(tag, 'chats');
    if (!Array.isArray(data.chats)) throw new Error('Список чатов временно недоступен.');
    return { tag, chats: data.chats.filter(c => valid(c?.chatId)).map(c => ({
      id: c.chatId, title: String(c.title || 'Чат Schai GPT').slice(0, 60), updatedAt: Date.parse(c.lastAt) || 0,
    })) };
  }

  async function open({ tag, id }) {
    if (!tag || !valid(id)) throw new Error('Выберите чат Schai.ru заново.');
    await flush(tag);
    const data = await api(tag, 'history?chatId=' + encodeURIComponent(id));
    if (!Array.isArray(data.messages)) throw new Error('История чата временно недоступна.');
    const seen = new Set();
    const messages = [];
    for (const m of data.messages) {
      if (!Number.isSafeInteger(m?.seq) || seen.has(m.seq) || !['user','assistant'].includes(m.role)) continue;
      seen.add(m.seq);
      messages.push({
        seq: m.seq, role: m.role, content: String(m.content || '').slice(0, 20000),
        imageUrl: m.imageUrl || '', videoUrl: m.videoUrl || '', audioUrl: m.audioUrl || '',
      });
    }
    return { tag, id, messages };
  }

  function append(chat, role, text) {
    const { tag, id, messages } = chat;
    if (!tag || !valid(id)) throw new Error('Не выбран облачный чат.');
    const row = makeRow(messages, role, text);
    const entries = read(tag);
    entries.push({ id: randomUUID(), chatId: id, row });
    write(tag, entries);
    messages.push(row);
  }

  async function copy(tag, local) {
    check(tag);
    if (!/^chat_[a-f0-9]{16}$/.test(local?.id || '')) throw new Error('Выберите локальный чат.');
    const rows = [];
    for (const m of local.messages || []) {
      if (m.type !== m.role || !['user', 'assistant'].includes(m.role) || !m.content?.trim()) continue;
      for (const chunk of m.content.match(/[\s\S]{1,10000}/gu) || []) rows.push(makeRow(rows, m.role, chunk));
    }
    if (!rows.length) throw new Error('В чате нет текстовых сообщений.');
    // Only an explicit copy may export an existing local chat. Identical exports reuse the same ID.
    const digest = createHash('sha256').update(JSON.stringify([local.id, rows.map(m => m.seq)])).digest('hex');
    const id = 'copy_' + digest.slice(0, 32);
    const previous = await open({ tag, id });
    if (!previous.messages.length) {
      const pending = rows.map(row => ({ id: randomUUID(), chatId: id, row }));
      write(tag, [...read(tag), ...pending]);
      await flush(tag);
    }
    return { tag, id };
  }

  return { list, open, append, flush, check, copy, create: tag => ({ tag: check(tag), id: 'desktop_' + randomUUID(), messages: [] }) };
}

module.exports = { createCloudChats, makeRow };
