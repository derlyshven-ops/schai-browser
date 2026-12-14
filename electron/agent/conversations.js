'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_CONVERSATIONS = 80;
const MAX_MESSAGES = 400;

function storePath(userDataPath) {
  return path.join(userDataPath, 'agent-conversations.json');
}

function now() {
  return Date.now();
}

function newId(prefix = 'c') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function emptyStore() {
  return { version: 1, activeId: null, conversations: [] };
}

function titleFromText(text) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return 'Новый чат';
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

function loadStore(userDataPath) {
  try {
    const raw = fs.readFileSync(storePath(userDataPath), 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.conversations)) return emptyStore();
    return {
      version: 1,
      activeId: data.activeId || null,
      activeByProject: data.activeByProject || {},
      conversations: data.conversations,
    };
  } catch {
    return emptyStore();
  }
}

function saveStore(userDataPath, store) {
  const next = {
    version: 1,
    activeId: store.activeId || null,
    conversations: (store.conversations || []).slice(0, MAX_CONVERSATIONS),
  };
  next.activeByProject=Object.fromEntries(next.conversations.filter(c=>c.projectId && store.activeByProject?.[c.projectId]===c.id).map(c=>[c.projectId,c.id]));
  const active=next.conversations.find(c=>c.id===next.activeId);
  if(active?.projectId)next.activeByProject[active.projectId]=active.id;
  fs.mkdirSync(userDataPath, { recursive: true });
  fs.writeFileSync(storePath(userDataPath), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function publicConversation(conv, { withMessages = false } = {}) {
  if (!conv) return null;
  const base = {
    id: conv.id,
    title: conv.title || 'Новый чат',
    projectId: conv.projectId || null,
    createdAt: conv.createdAt || 0,
    updatedAt: conv.updatedAt || 0,
    messageCount: Array.isArray(conv.messages) ? conv.messages.length : 0,
  };
  if (!withMessages) return base;
  return { ...base, messages: Array.isArray(conv.messages) ? conv.messages : [] };
}

function listConversations(userDataPath, { projectId } = {}) {
  const store = loadStore(userDataPath);
  let list = [...store.conversations];
  if (projectId) {
    list = list.filter((c) => !c.projectId || c.projectId === projectId);
  }
  const items = list
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((c) => publicConversation(c));
  const activeStillVisible = items.some((c) => c.id === store.activeId);
  return {
    activeId: activeStillVisible ? store.activeId : items[0]?.id || store.activeId,
    conversations: items,
    projectId: projectId || null,
  };
}

function getConversation(userDataPath, id) {
  const store = loadStore(userDataPath);
  const conv = store.conversations.find((c) => c.id === id) || null;
  return publicConversation(conv, { withMessages: true });
}

function ensureActiveConversation(userDataPath, { projectId } = {}) {
  const store = loadStore(userDataPath);
  let conv = store.conversations.find((c) => c.id === store.activeId);
  if(conv && (!projectId || (conv.projectId===projectId && store.activeByProject?.[projectId]===conv.id)))
    return publicConversation(conv,{withMessages:true});
  if (conv && projectId && conv.projectId !== projectId) {
    conv = null;
  }
  if (!conv && projectId) {
    conv =
      store.conversations.find(c=>c.projectId===projectId && c.id===store.activeByProject?.[projectId]) ||
      store.conversations.find(c=>c.projectId===projectId) ||
      store.conversations.find(c=>!c.projectId) || null;
  }
  if (!conv) {
    conv = {
      id: newId('chat'),
      title: 'Новый чат',
      projectId: projectId || null,
      createdAt: now(),
      updatedAt: now(),
      messages: [],
    };
    store.conversations.unshift(conv);
  } else if (projectId && !conv.projectId) {
    conv.projectId = projectId;
  }
  store.activeId = conv.id;
  saveStore(userDataPath, store);
  return publicConversation(conv, { withMessages: true });
}

function createConversation(userDataPath, title = 'Новый чат', opts = {}) {
  const store = loadStore(userDataPath);
  if (opts.background && store.conversations.length >= MAX_CONVERSATIONS) throw Error('Освободите место для нового чата.');
  const projectId = opts.projectId || null;
  const conv = {
    id: newId('chat'),
    title: titleFromText(title) || 'Новый чат',
    projectId,
    createdAt: now(),
    updatedAt: now(),
    messages: [],
  };
  store.conversations.unshift(conv);
  if (!opts.background) store.activeId = conv.id;
  saveStore(userDataPath, store);
  return publicConversation(conv, { withMessages: true });
}

function setActiveConversation(userDataPath, id) {
  const store = loadStore(userDataPath);
  const conv = store.conversations.find((c) => c.id === id);
  if (!conv) throw new Error('Чат не найден');
  store.activeId = id;
  saveStore(userDataPath, store);
  return publicConversation(conv, { withMessages: true });
}

function renameConversation(userDataPath, id, title) {
  const store = loadStore(userDataPath);
  const conv = store.conversations.find((c) => c.id === id);
  if (!conv) throw new Error('Чат не найден');
  conv.title = titleFromText(title) || conv.title;
  conv.updatedAt = now();
  saveStore(userDataPath, store);
  return publicConversation(conv);
}

function deleteConversation(userDataPath, id) {
  const store = loadStore(userDataPath);
  store.conversations = store.conversations.filter((c) => c.id !== id);
  if (store.activeId === id) {
    store.activeId = store.conversations[0]?.id || null;
  }
  if (!store.activeId) {
    const created = createConversation(userDataPath);
    return { activeId: created.id, conversations: listConversations(userDataPath).conversations };
  }
  saveStore(userDataPath, store);
  return listConversations(userDataPath);
}

function appendMessage(userDataPath, conversationId, message, opts = {}) {
  const store = loadStore(userDataPath);
  const conv = store.conversations.find((c) => c.id === conversationId);
  if (!conv) throw new Error('Чат не найден');
  const entry = {
    id: message.id || newId('m'),
    role: message.role || 'assistant',
    type: message.type || message.role || 'assistant',
    content: String(message.content || ''),
    tool: message.tool || '',
    label: message.label || '',
    summary: message.summary || '',
    ok: typeof message.ok === 'boolean' ? message.ok : null,
    createdAt: message.createdAt || now(),
    // Вложения сообщения и карточка готового документа — тоже переживают перезапуск.
    ...(Array.isArray(message.attachments) && message.attachments.length ? { attachments: message.attachments.slice(0, 6) } : {}),
    ...(message.type === 'file' ? { path: String(message.path || message.content || ''), created: !!message.created, kind: String(message.kind || '') } : {}),
  };
  conv.messages = [...(conv.messages || []), entry].slice(-MAX_MESSAGES);
  if (entry.role === 'user' && (!conv.title || conv.title === 'Новый чат')) {
    conv.title = titleFromText(entry.content);
  }
  conv.updatedAt = now();
  if (!opts.background) store.activeId = conv.id;
  saveStore(userDataPath, store);
  return entry;
}

/**
 * Prior turns for the model. Tool activity is folded into the assistant turn as a
 * compact trail, so «продолжи» / «а теперь поправь» keep working across turns.
 */
function historyForModel(userDataPath, conversationId, limit = 24) {
  const conv = getConversation(userDataPath, conversationId);
  if (!conv) return [];
  const out = [];
  let pendingTrail = [];
  let pendingTexts = [];
  const flushAssistant = () => {
    if (!pendingTrail.length && !pendingTexts.length) return;
    const parts = [];
    if (pendingTrail.length) {
      parts.push(
        '[Выполненные действия]\n' + pendingTrail.slice(-12).map((t) => `- ${t}`).join('\n')
      );
    }
    if (pendingTexts.length) parts.push(pendingTexts.join('\n\n'));
    out.push({ role: 'assistant', content: parts.join('\n\n').slice(0, 12000) });
    pendingTrail = [];
    pendingTexts = [];
  };
  for (const m of conv.messages || []) {
    if (m.role === 'user' && m.type === 'user') {
      flushAssistant();
      out.push({ role: 'user', content: String(m.content || '') });
      continue;
    }
    if (m.role !== 'assistant') continue;
    if (m.type === 'assistant') {
      const text = String(m.content || '').trim();
      if (text) pendingTexts.push(text);
    } else if (m.type === 'tool_result') {
      const summary = String(m.summary || m.content || '').replace(/\s+/g, ' ').trim();
      pendingTrail.push(`${m.tool || 'tool'}${m.ok === false ? ' (ошибка)' : ''}: ${summary.slice(0, 160)}`);
    }
  }
  flushAssistant();
  return out.slice(-limit);
}

// Explicit, local-only project search. Never include tool payloads, other projects or cloud chats.
function searchConversations(userDataPath, query, projectId, currentId) {
  if (query.length < 2 || query.length > 160) throw Error('Используйте /search и фразу длиной от 2 до 160 символов.');
  const needle = query.toLowerCase();
  const matches = [];
  const chats = loadStore(userDataPath).conversations
    .filter(c => c.id !== currentId && (c.projectId || null) === (projectId || null))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const chat of chats) {
    for (const m of [...(chat.messages || [])].reverse()) {
      if (m.type !== m.role || !['user', 'assistant'].includes(m.role)) continue;
      const text = String(m.content || '').replace(/\s+/g, ' ');
      const index = text.toLowerCase().indexOf(needle);
      if (index < 0 || text.startsWith('/search ')) continue;
      matches.push({ title: chat.title, snippet: text.slice(Math.max(0, index - 64), index + needle.length + 100) });
      break;
    }
    if (matches.length === 8) break;
  }
  return matches;
}

module.exports = {
  searchConversations,
  listConversations,
  getConversation,
  ensureActiveConversation,
  createConversation,
  setActiveConversation,
  renameConversation,
  deleteConversation,
  appendMessage,
  historyForModel,
  titleFromText,
};
