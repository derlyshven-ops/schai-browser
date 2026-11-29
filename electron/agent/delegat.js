'use strict';

/**
 * Делегат — бот-мост мессенджера schai.ru к корпоративному порталу (ИИ-агент на сервере клиента).
 *
 * Desktop ходит ровно тем же путём, что мессенджер: пишет сообщение от имени пользователя в его
 * диалог с @delegat (PostgREST, RLS «свои диалоги»), дальше триггер enqueue_bot_update →
 * bot-webhook-dispatcher → /api/corp/inbound/schai → портал. Портал отвечает через 2–5 мин одним
 * итоговым сообщением (длинное — несколькими частями подряд) в тот же диалог; мы его опрашиваем.
 * Поэтому переписка видна и в мессенджере. Сервер schai.ru и портал для этого не менялись.
 *
 * «Подключён» = у пользователя есть диалог с @delegat (он заводится при привязке на /corp-link) и
 * последнее сообщение Делегата в нём — не «Этот мессенджер не привязан…». Точную привязку знает
 * только сервер (corp_links закрыта от клиентов); после привязки портал присылает «Портал: проверка
 * уведомлений…», и Делегат снова считается подключённым.
 */

const { schaiFetch, abortError } = require('./http-fetch');
const { SUPABASE_URL, supabaseAnonKey } = require('./schai-api');

const DELEGAT_ACCOUNT_ID = '3dafe266-b448-4a3d-bb69-c1bce1f10a64';
const REPLY_TIMEOUT_MS = 15 * 60 * 1000;
/** Части одного длинного ответа приходят подряд за ~1 с — ждём хвост, прежде чем вернуть ответ. */
const TAIL_WAIT_MS = 4000;
/** Уведомления портала («Портал: Регламент…», «Портал: проверка…») — не ответ на вопрос. */
const NOTIFICATION_RE = /^Портал:\s/;
/** Ответ schai.ru, когда привязки к порталу нет (DELEGAT_TEXTS.notLinked в corpPortal.ts). */
const NOT_LINKED_RE = /не привязан к корпоративному порталу/i;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

async function rest(pathAndQuery, { accessToken, method = 'GET', body, signal, prefer } = {}) {
  const headers = {
    apikey: supabaseAnonKey(),
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const res = await schaiFetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json?.message || text.slice(0, 200) || `HTTP ${res.status}`;
    const err = new Error(`Делегат: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function findConversation({ accessToken, userId, signal }) {
  if (!accessToken || !userId) return null;
  const me = encodeURIComponent(userId);
  const bot = DELEGAT_ACCOUNT_ID;
  const rows = await rest(
    `conversations?select=id&or=(and(user1_id.eq.${me},user2_id.eq.${bot}),and(user1_id.eq.${bot},user2_id.eq.${me}))&limit=1`,
    { accessToken, signal }
  );
  return Array.isArray(rows) && rows[0]?.id ? String(rows[0].id) : null;
}

let statusCache = { at: 0, userId: '', value: null };
/** { linked, conversationId } — кэш 10 минут на пользователя (как у «Schai Cursor»). */
async function delegatStatus({ accessToken, userId, force = false } = {}) {
  if (!accessToken || !userId) return { linked: false, conversationId: null };
  if (!force && statusCache.userId === userId && statusCache.value && Date.now() - statusCache.at < 10 * 60 * 1000) {
    return statusCache.value;
  }
  try {
    const conversationId = await findConversation({ accessToken, userId });
    let linked = Boolean(conversationId);
    if (conversationId) {
      const last = await rest(
        `messages?select=content&conversation_id=eq.${encodeURIComponent(conversationId)}` +
          `&sender_id=eq.${DELEGAT_ACCOUNT_ID}&order=id.desc&limit=1`,
        { accessToken }
      );
      if (Array.isArray(last) && last[0] && NOT_LINKED_RE.test(String(last[0].content || ''))) linked = false;
    }
    const value = { linked, conversationId };
    statusCache = { at: Date.now(), userId, value };
    return value;
  } catch {
    return statusCache.userId === userId && statusCache.value ? statusCache.value : { linked: false, conversationId: null };
  }
}

async function sendToBot({ accessToken, userId, conversationId, text, signal }) {
  const rows = await rest('messages?select=id,created_at', {
    accessToken,
    method: 'POST',
    body: { conversation_id: conversationId, sender_id: userId, content: String(text) },
    prefer: 'return=representation',
    signal,
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.id) throw new Error('Делегат: сообщение не сохранилось');
  return { id: Number(row.id), createdAt: String(row.created_at) };
}

async function botMessagesAfter({ accessToken, conversationId, afterId, signal, botId = DELEGAT_ACCOUNT_ID }) {
  const rows = await rest(
    `messages?select=id,content,created_at&conversation_id=eq.${encodeURIComponent(conversationId)}` +
      `&sender_id=eq.${encodeURIComponent(botId)}&id=gt.${Number(afterId) || 0}&order=id.asc&limit=20`,
    { accessToken, signal }
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * Ждём ответ бота на сообщение afterId → { answer, lastId }. Уведомления портала у Делегата
 * пропускаем; части длинного ответа склеиваем. getToken() — свежий access token (за 15 минут
 * он может смениться).
 */
async function waitForReply({
  getToken,
  conversationId,
  afterId,
  signal,
  timeoutMs = REPLY_TIMEOUT_MS,
  onWaiting,
  botId = DELEGAT_ACCOUNT_ID,
}) {
  const isDelegat = botId === DELEGAT_ACCOUNT_ID;
  const started = Date.now();
  let lastId = afterId;
  const parts = [];
  let firstAt = 0;
  let tick = 0;
  while (true) {
    if (signal?.aborted) throw abortError();
    const elapsed = Date.now() - started;
    if (!parts.length && elapsed > timeoutMs) {
      const err = new Error(
        isDelegat
          ? `Корпоративный ИИ не ответил за ${Math.round(timeoutMs / 60000)} мин. Ответ придёт в диалог с Делегатом в мессенджере schai.ru.`
          : `Бот не ответил за ${Math.round(timeoutMs / 60000)} мин. Если ответит позже — он появится в этом чате и в мессенджере schai.ru.`
      );
      err.code = 'DELEGAT_TIMEOUT';
      throw err;
    }
    let rows = [];
    try {
      rows = await botMessagesAfter({ accessToken: await getToken(), conversationId, afterId: lastId, signal, botId });
    } catch (err) {
      if (signal?.aborted) throw abortError();
      // Сеть моргнула — повторим на следующем круге, ответ никуда не денется.
      if (err?.status === 401 || err?.status === 403) throw err;
    }
    for (const row of rows) {
      lastId = Math.max(lastId, Number(row.id) || 0);
      const content = String(row.content || '').trim();
      if (!content || (isDelegat && NOTIFICATION_RE.test(content))) continue;
      parts.push(content);
      if (!firstAt) firstAt = Date.now();
    }
    if (parts.length && Date.now() - firstAt >= TAIL_WAIT_MS) return { answer: parts.join('\n\n'), lastId };
    if (!parts.length && typeof onWaiting === 'function' && tick % 5 === 0) onWaiting(elapsed);
    tick += 1;
    await sleep(parts.length ? 1500 : elapsed < 60_000 ? 3000 : 5000, signal);
  }
}

/** Один вопрос — один ответ: то, чем пользуются и режим «Делегат», и инструмент corp_ask. */
async function askDelegat({ getToken, userId, text, signal, onWaiting, timeoutMs }) {
  const accessToken = await getToken();
  let conversationId = (await delegatStatus({ accessToken, userId })).conversationId;
  if (!conversationId) conversationId = (await delegatStatus({ accessToken, userId, force: true })).conversationId;
  if (!conversationId) {
    const err = new Error(
      'Делегат не подключён к этому аккаунту schai.ru. Привяжите мессенджер в корпоративном портале: «Подключения» → «Уведомления».'
    );
    err.code = 'DELEGAT_NOT_LINKED';
    throw err;
  }
  const sent = await sendToBot({ accessToken, userId, conversationId, text, signal });
  const { answer } = await waitForReply({ getToken, conversationId, afterId: sent.id, signal, onWaiting, timeoutMs });
  if (NOT_LINKED_RE.test(answer)) {
    statusCache = { at: Date.now(), userId, value: { linked: false, conversationId } };
    const err = new Error(answer);
    err.code = 'DELEGAT_NOT_LINKED';
    throw err;
  }
  return { answer, conversationId, messageId: sent.id };
}

/** Остановить задачу в портале (команда Делегата /stop) — когда пользователь нажал «Стоп». */
async function stopDelegatTask({ accessToken, userId }) {
  try {
    const { conversationId } = await delegatStatus({ accessToken, userId });
    if (conversationId) await sendToBot({ accessToken, userId, conversationId, text: '/stop' });
  } catch {
    /* best effort */
  }
}

/**
 * Вопрос от имени вошедшего пользователя Desktop (общий для режима «Делегат» и инструмента corp_ask).
 * На «Стоп» останавливает и задачу в портале, иначе её ответ придёт как ответ на следующий вопрос.
 */
async function askForUser({ userDataPath, text, signal, onWaiting }) {
  const { ensureFreshTokens, userIdFromJwt } = require('./schai-session');
  const tokens = await ensureFreshTokens(userDataPath);
  if (!tokens?.access_token) throw new Error('Для Делегата нужен вход в Schai: https://schai.ru/login');
  const userId = String(tokens.user_id || userIdFromJwt(tokens.access_token) || '');
  try {
    return await askDelegat({
      getToken: async () => (await ensureFreshTokens(userDataPath))?.access_token || tokens.access_token,
      userId,
      text,
      signal,
      onWaiting,
    });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') void stopDelegatTask({ accessToken: tokens.access_token, userId });
    throw err;
  }
}

// ─── Боты мессенджера schai.ru в окне агента (раздел «Боты») ────────────────────────────────

/** Диалоги пользователя с ботами (profiles.is_bot) — свежие сверху, Делегат первым. */
async function listBotChats({ accessToken, userId, signal }) {
  if (!accessToken || !userId) return [];
  const me = encodeURIComponent(userId);
  const convs = await rest(
    `conversations?select=id,user1_id,user2_id,last_message_at,updated_at,is_group` +
      `&or=(user1_id.eq.${me},user2_id.eq.${me})&order=last_message_at.desc.nullslast&limit=500`,
    { accessToken, signal }
  );
  const byPeer = new Map();
  for (const c of Array.isArray(convs) ? convs : []) {
    if (c.is_group || !c.user2_id) continue;
    const peer = c.user1_id === userId ? c.user2_id : c.user1_id;
    if (peer && !byPeer.has(peer)) byPeer.set(peer, c);
  }
  const ids = [...byPeer.keys()];
  const bots = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80).map(encodeURIComponent).join(',');
    const rows = await rest(
      `profiles?select=id,username,display_name,avatar_url&is_bot=is.true&id=in.(${chunk})`,
      { accessToken, signal }
    );
    for (const p of Array.isArray(rows) ? rows : []) {
      const c = byPeer.get(p.id);
      bots.push({
        botId: String(p.id),
        conversationId: String(c.id),
        username: p.username || '',
        name: String(p.display_name || '').trim() || (p.username ? `@${p.username}` : 'Бот'),
        avatar: p.avatar_url || '',
        lastAt: c.last_message_at || c.updated_at || null,
        delegat: p.id === DELEGAT_ACCOUNT_ID,
      });
    }
  }
  bots.sort((a, b) => (b.delegat - a.delegat) || String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
  return bots;
}

/** Убираем служебные метки мессенджера: «__REPLY__:<id>:<превью>\n», медиа-маркеры. */
function messengerText(content) {
  let text = String(content || '');
  if (/^__REPLY__:\d+:/.test(text)) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : '';
  if (/^__(IMG|VIDEO|VOICE|RUTUBE|STICKER|ALBUM|FWD|E2EE|FILE|DOC)__/.test(text)) return '[вложение — откройте в мессенджере schai.ru]';
  return text;
}

/** Переписка с ботом: последние limit сообщений или всё новее afterId (по возрастанию id). */
async function botHistory({ accessToken, userId, conversationId, afterId = 0, limit = 40, signal }) {
  const conv = encodeURIComponent(conversationId);
  const rows = afterId
    ? await rest(
        `messages?select=id,sender_id,content,created_at&conversation_id=eq.${conv}&id=gt.${Number(afterId) || 0}&order=id.asc&limit=100`,
        { accessToken, signal }
      )
    : await rest(
        `messages?select=id,sender_id,content,created_at&conversation_id=eq.${conv}&order=id.desc&limit=${Number(limit) || 40}`,
        { accessToken, signal }
      );
  const list = (Array.isArray(rows) ? rows : []).slice();
  if (!afterId) list.reverse();
  return list.map((m) => ({
    id: Number(m.id),
    mine: m.sender_id === userId,
    content: messengerText(m.content),
    createdAt: m.created_at,
  }));
}

/** Сообщение боту из окна агента → { answer, lastId }. Для Делегата — с проверкой привязки. */
async function askBot({ getToken, userId, botId, conversationId, text, signal, timeoutMs }) {
  const accessToken = await getToken();
  const sent = await sendToBot({ accessToken, userId, conversationId, text, signal });
  const { answer, lastId } = await waitForReply({ getToken, conversationId, afterId: sent.id, signal, timeoutMs, botId });
  if (botId === DELEGAT_ACCOUNT_ID) {
    statusCache = { at: Date.now(), userId, value: { linked: !NOT_LINKED_RE.test(answer), conversationId } };
  }
  return { answer, lastId, messageId: sent.id };
}

function formatWait(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  return sec < 60 ? `${sec} с` : `${Math.floor(sec / 60)} мин ${String(sec % 60).padStart(2, '0')} с`;
}

module.exports = {
  DELEGAT_ACCOUNT_ID,
  listBotChats,
  botHistory,
  askBot,
  messengerText,
  askForUser,
  formatWait,
  delegatStatus,
  askDelegat,
  stopDelegatTask,
  waitForReply,
  NOTIFICATION_RE,
  NOT_LINKED_RE,
};
