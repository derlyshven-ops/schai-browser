'use strict';

/**
 * Schai site APIs used by Desktop Agent.
 * - Classic Schai GPT → Persona API (/api/persona/…)
 * - Premium / OpenRouter models → /api/persona-gpt/chat-stream (Bearer Supabase)
 */

const { schaiFetch, isAbortError, abortError } = require('./http-fetch');

// SCHAI_SITE_ORIGIN — только для проверок (например, https://dev.schai.ru — тестовый сайт с той же базой).
const SITE_ORIGIN = String(process.env.SCHAI_SITE_ORIGIN || 'https://schai.ru').replace(/\/+$/, '');
const PERSONA_BASE = `${SITE_ORIGIN}/api/persona`;
const PREMIUM_CHAT_URL = `${SITE_ORIGIN}/api/persona-gpt/chat-stream`;
const SUPABASE_URL = 'https://supabase.schai.ru';

// Public anon key (same as NEXT_PUBLIC_SUPABASE_ANON_KEY on schai.ru)
let SUPABASE_ANON_KEY =
  process.env.SCHAI_SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBhc2lwcmVqam5qd2ZzYXl2YXVuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjUwNTYzNDgsImV4cCI6MjA4MDYzMjM0OH0.ElTgvKmphL68NYam4Vb8cLNLP8wWA7KXntMxHeh2djM';

function setSupabaseAnonKey(key) {
  if (key && String(key).length > 40) SUPABASE_ANON_KEY = String(key).trim();
}

function supabaseAnonKey() {
  return SUPABASE_ANON_KEY;
}

function personaHeaders({ apiKey, accessToken, json = true } = {}) {
  // Сайт должен знать, что спрашивает агент рабочего стола: у него свой SSH, файлы и терминал Mac
  // (без этого сайт подсовывал «подключи сервер в Личном помощнике»).
  const headers = { 'X-Schai-Desktop': '1' };
  if (json) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (apiKey) headers['X-API-Key'] = apiKey;
  return headers;
}

async function parsePersonaEnvelope(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg =
      (data && (data.error || data.detail || data.message)) ||
      text.slice(0, 300) ||
      `HTTP ${res.status}`;
    const err = new Error(String(msg));
    err.status = res.status;
    throw err;
  }
  if (data && typeof data === 'object' && 'success' in data) {
    if (!data.success) {
      const err = new Error(String(data.error || 'Persona API error'));
      err.status = res.status;
      throw err;
    }
    return data.data;
  }
  return data;
}

// Аудит 18.10.2026: сайт выдаёт ключ Persona только вошедшему пользователю и только на его email —
// поэтому вход/регистрация идут с токеном сайта (Authorization: Bearer).
async function personaLogin(email, accessToken) {
  const res = await schaiFetch(`${PERSONA_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify({ email: String(email || '').trim().toLowerCase() }),
  });
  return parsePersonaEnvelope(res);
}

async function personaRegister({ email, name, accessToken }) {
  const res = await schaiFetch(`${PERSONA_BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify({
      email: String(email || '').trim().toLowerCase(),
      name: String(name || email || 'User').trim(),
    }),
  });
  return parsePersonaEnvelope(res);
}

async function personaMe({ apiKey, accessToken }) {
  const res = await schaiFetch(`${PERSONA_BASE}/api/auth/me`, {
    headers: personaHeaders({ apiKey, accessToken }),
  });
  return parsePersonaEnvelope(res);
}

async function personaStats({ apiKey, accessToken }) {
  const res = await schaiFetch(`${PERSONA_BASE}/api/stats`, {
    headers: personaHeaders({ apiKey, accessToken }),
  });
  return parsePersonaEnvelope(res);
}

async function ensurePersonaApiKey({ email, name, accessToken }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) throw new Error('Нужен email аккаунта Schai');
  try {
    const data = await personaLogin(cleanEmail, accessToken);
    if (data?.api_key) return data;
  } catch (_) {
    /* try register */
  }
  const data = await personaRegister({
    email: cleanEmail,
    name: name || cleanEmail.split('@')[0] || 'User',
    accessToken,
  });
  if (!data?.api_key) throw new Error('Не удалось получить Persona API key');
  // touch me to link supabase if possible
  try {
    await personaMe({ apiKey: data.api_key, accessToken });
  } catch (_) {
    /* ignore */
  }
  return data;
}

/**
 * Classic Schai GPT chat (Persona).
 * @param {object} opts
 * @param {string} opts.text
 * @param {string|null} [opts.imageBase64] raw base64 (no data: prefix)
 * @param {Array<{role:string,content:string}>} [opts.messages]
 * @param {boolean} [opts.stream]
 * @param {boolean} [opts.webSearch] site usually prefetches /api/skills/web-search and keeps this false
 * @param {string|null} [opts.skillId] Persona skill mode (health, fitness, …)
 * @param {(delta:string, full:string)=>void} [opts.onDelta]
 */
async function chatClassic({
  apiKey,
  accessToken,
  text,
  imageBase64 = null,
  messages = null,
  stream = true,
  webSearch = false,
  skillId = null,
  onDelta = null,
  signal = null,
}) {
  const body = {
    text: String(text || ''),
    image: imageBase64 || null,
    webSearch: !!webSearch,
    skillId: skillId || null,
  };
  if (Array.isArray(messages) && messages.length) {
    const clean = messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
      .map((m) => ({ role: m.role, content: String(m.content || '').trim().slice(0, 24000) }));
    // Keep the first message (agent instructions) even when the transcript is long.
    body.messages = clean.length > 24 ? [clean[0], ...clean.slice(-23)] : clean;
  }

  // Vision / image path: non-stream message endpoint (stream ignores image today)
  if (imageBase64 || !stream) {
    const res = await schaiFetch(`${PERSONA_BASE}/api/chat/message`, {
      method: 'POST',
      headers: personaHeaders({ apiKey, accessToken }),
      body: JSON.stringify(body),
      signal,
    });
    const data = await parsePersonaEnvelope(res);
    const reply = String(data?.reply || '').trim();
    if (onDelta && reply) onDelta(reply, reply);
    return { role: 'assistant', content: reply };
  }

  const res = await schaiFetch(`${PERSONA_BASE}/api/chat/message/stream`, {
    method: 'POST',
    headers: personaHeaders({ apiKey, accessToken }),
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    // fallback non-stream
    const res2 = await schaiFetch(`${PERSONA_BASE}/api/chat/message`, {
      method: 'POST',
      headers: personaHeaders({ apiKey, accessToken }),
      body: JSON.stringify(body),
      signal,
    });
    const data = await parsePersonaEnvelope(res2);
    const reply = String(data?.reply || '').trim();
    if (onDelta && reply) onDelta(reply, reply);
    return { role: 'assistant', content: reply };
  }

  return readPersonaSse(res, onDelta, signal);
}

/**
 * Premium / OpenRouter models via site chat-stream (billed on server).
 */
async function chatPremium({
  accessToken,
  model,
  messages,
  webSearch = true,
  skillId = null,
  onDelta = null,
  tools = null,
  signal = null,
}) {
  if (!accessToken) throw new Error('Нужна авторизация на schai.ru');
  const thread = (messages || [])
    .filter(
      (m) =>
        m &&
        (m.role === 'system' || m.role === 'user' || m.role === 'assistant') &&
        String(m.content || '').trim()
    )
    .map((m) => ({
      role: m.role,
      content: String(m.content || '').trim().slice(0, 24000),
    }));
  // Long tool runs still need the client action protocol on every round.
  if (thread.length > 28) thread.splice(thread[0].role === 'system' ? 1 : 0, thread.length - 28);
  if (!thread.some((m) => m.role === 'user' || m.role === 'assistant')) {
    throw new Error('Пустой диалог');
  }

  const body = {
    messages: thread,
    webSearch: !!webSearch,
    model: model || 'schai-gpt',
    skillId: skillId || null,
  };
  // Forward OpenAI-style tools when the site/OpenRouter path supports them.
  // Prevents models from inventing Cursor names like "shell".
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const res = await schaiFetch(PREMIUM_CHAT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'X-Schai-Desktop': '1',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const t = await res.text().catch(() => '');
    const err = new Error(`Schai GPT ${res.status}: ${t.slice(0, 400)}`);
    err.status = res.status;
    throw err;
  }

  return readPersonaSse(res, onDelta, signal);
}

function mergeToolCallDeltas(bucket, deltas) {
  if (!Array.isArray(deltas)) return;
  for (const part of deltas) {
    const idx = Number.isInteger(part.index) ? part.index : bucket.length;
    if (!bucket[idx]) {
      bucket[idx] = {
        id: part.id || `call_${idx}`,
        type: 'function',
        function: { name: '', arguments: '' },
      };
    }
    if (part.id) bucket[idx].id = part.id;
    if (part.function?.name) bucket[idx].function.name += part.function.name;
    if (part.function?.arguments) bucket[idx].function.arguments += part.function.arguments;
  }
}

function toolCallsToContent(toolCalls) {
  const first = (toolCalls || []).find((t) => t?.function?.name);
  if (!first) return '';
  let args = {};
  try {
    args = JSON.parse(first.function.arguments || '{}');
  } catch {
    args = { raw: first.function.arguments || '' };
  }
  return JSON.stringify({ tool: first.function.name, args });
}

async function readPersonaSse(res, onDelta, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  const toolCallBucket = [];
  const abortRead = () => {
    try {
      reader.cancel();
    } catch (_) {
      /* ignore */
    }
  };
  if (signal?.aborted) {
    abortRead();
    throw abortError();
  }
  signal?.addEventListener?.('abort', abortRead, { once: true });

  try {
  while (true) {
    if (signal?.aborted) {
      abortRead();
      throw abortError();
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() || '';
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const json = JSON.parse(data);
        if (json.error) throw new Error(String(json.error));
        const choice = json.choices?.[0];
        const deltaObj = choice?.delta || {};
        const delta =
          typeof json.delta === 'string'
            ? json.delta
            : typeof deltaObj.content === 'string'
              ? deltaObj.content
              : '';
        if (deltaObj.tool_calls) mergeToolCallDeltas(toolCallBucket, deltaObj.tool_calls);
        if (Array.isArray(json.tool_calls)) mergeToolCallDeltas(toolCallBucket, json.tool_calls);
        if (delta) {
          content += delta;
          if (onDelta) onDelta(delta, content);
        }
      } catch (err) {
        if (err.message && !err.message.includes('JSON')) throw err;
      }
    }
  }

  // Native function-calling → same JSON shape our orchestrator already parses.
  if (!content.trim() && toolCallBucket.length) {
    content = toolCallsToContent(toolCallBucket);
    if (content && onDelta) onDelta(content, content);
  } else if (toolCallBucket.length && !/"tool"\s*:/.test(content)) {
    const asJson = toolCallsToContent(toolCallBucket);
    if (asJson) content = asJson;
  }

  return { role: 'assistant', content, toolCalls: toolCallBucket.filter(Boolean) };
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw abortError();
    throw err;
  } finally {
    signal?.removeEventListener?.('abort', abortRead);
  }
}

async function supabasePasswordLogin(email, password) {
  const res = await schaiFetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify({
      email: String(email || '').trim().toLowerCase(),
      password: String(password || ''),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error_description || data?.msg || data?.error || `Вход не удался (${res.status})`);
  }
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
    expires_at: data.expires_at,
    user: data.user,
    email: data.user?.email || email,
  };
}

async function supabaseRefresh(refreshToken) {
  const res = await schaiFetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error_description || data?.msg || 'Не удалось обновить сессию');
  }
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || refreshToken,
    expires_in: data.expires_in,
    expires_at: data.expires_at,
    user: data.user,
    email: data.user?.email,
  };
}

/**
 * Logged-in user's `profiles` row (same avatar_url as schai.ru /user/…).
 * Note: `profiles.email` does not exist — selecting it makes PostgREST 400 every row.
 */
async function fetchProfileUsage({ accessToken, userId }) {
  if (!accessToken || !userId) return null;
  const selects = [
    'id,username,display_name,avatar_url,gpt_tokens_balance,gpt_tokens_expires_at,plan,plan_expires_at,is_whitelist,role',
    'id,username,display_name,avatar_url,gpt_tokens_balance,plan,is_whitelist,role',
    'id,username,display_name,avatar_url,role',
    'id,username,display_name,avatar_url',
  ];
  for (const select of selects) {
    const url =
      `${SUPABASE_URL}/rest/v1/profiles` +
      `?select=${encodeURIComponent(select)}` +
      `&id=eq.${encodeURIComponent(userId)}`;
    const res = await schaiFetch(url, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) continue;
    const rows = await res.json().catch(() => []);
    if (Array.isArray(rows) && rows[0]) return rows[0];
  }
  return null;
}

/** Same payload the public profile page uses (`/api/profile/bundle`). */
async function fetchSiteProfileBundle({ username, accessToken } = {}) {
  const u = String(username || '').trim();
  if (!u) return null;
  const headers = { Accept: 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  // Site /profile (own) and /user/<name> both resolve through mode=user&username=.
  const urls = [
    `${SITE_ORIGIN}/api/profile/bundle?mode=user&username=${encodeURIComponent(u)}`,
    `${SITE_ORIGIN}/api/profile/bundle?username=${encodeURIComponent(u)}`,
  ];
  for (const url of urls) {
    try {
      const res = await schaiFetch(url, { headers, cache: 'no-store' });
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      const profile = data?.profile || null;
      if (profile?.avatar_url || profile?.username) return profile;
    } catch (_) {
      /* try next */
    }
  }
  return null;
}

function isAbsurdTokenBalance(n) {
  const v = Number(n);
  // API sometimes returns sentinel "unlimited" as 1e18 etc.
  return Number.isFinite(v) && v >= 1e12;
}

function formatTokenState(profile, personaStats) {
  if (!profile && !personaStats) {
    return { mode: 'unknown', label: 'Токены: войдите на schai.ru', remaining: null };
  }
  const role = String(profile?.role || '').toLowerCase();
  const remHint = personaStats?.remaining ?? profile?.gpt_tokens_balance;
  if (role === 'admin' || profile?.is_whitelist || isAbsurdTokenBalance(remHint)) {
    return { mode: 'unlimited', label: 'Schai GPT: безлимит', remaining: null, profile, personaStats };
  }
  const plan = String(profile?.plan || '').trim().toLowerCase();
  const planExp = profile?.plan_expires_at ? new Date(profile.plan_expires_at) : null;
  const paidPlan =
    (plan === 'gpt300' || plan === 'gpt600' || plan === 'gpt1200') &&
    planExp &&
    Number.isFinite(planExp.getTime()) &&
    planExp.getTime() > Date.now();

  const balance = profile?.gpt_tokens_balance != null ? Number(profile.gpt_tokens_balance) : null;
  const tokExp = profile?.gpt_tokens_expires_at ? new Date(profile.gpt_tokens_expires_at) : null;
  const paidTokens =
    balance != null &&
    !isAbsurdTokenBalance(balance) &&
    tokExp &&
    Number.isFinite(tokExp.getTime()) &&
    tokExp.getTime() > Date.now();

  if (paidPlan || paidTokens) {
    const rem = Number.isFinite(balance) ? balance : personaStats?.remaining ?? null;
    if (isAbsurdTokenBalance(rem)) {
      return { mode: 'unlimited', label: 'Schai GPT: безлимит', remaining: null, profile, personaStats };
    }
    const until = (tokExp || planExp)?.toISOString?.()?.slice(0, 10) || '—';
    return {
      mode: 'paid',
      label: `Schai GPT: ${formatNum(rem)} ток. до ${until}`,
      remaining: rem,
      profile,
      personaStats,
    };
  }

  const rem = personaStats?.remaining;
  if (rem != null) {
    if (isAbsurdTokenBalance(rem)) {
      return { mode: 'unlimited', label: 'Schai GPT: безлимит', remaining: null, profile, personaStats };
    }
    if (Number(rem) <= 0) {
      return {
        mode: 'empty',
        label: 'Schai GPT: токены закончились — пополните на schai.ru',
        remaining: 0,
        profile,
        personaStats,
      };
    }
    return {
      mode: 'free',
      label: `Schai GPT: осталось ${formatNum(rem)} ток.`,
      remaining: rem,
      profile,
      personaStats,
    };
  }

  return {
    mode: 'free',
    label: 'Schai GPT: базовый доступ',
    remaining: null,
    profile,
    personaStats,
  };
}

function formatNum(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  if (isAbsurdTokenBalance(n)) return '∞';
  return Number(n).toLocaleString('ru-RU');
}

module.exports = {
  SITE_ORIGIN,
  PERSONA_BASE,
  PREMIUM_CHAT_URL,
  SUPABASE_URL,
  setSupabaseAnonKey,
  supabaseAnonKey,
  personaLogin,
  personaRegister,
  personaMe,
  personaStats,
  ensurePersonaApiKey,
  chatClassic,
  chatPremium,
  supabasePasswordLogin,
  supabaseRefresh,
  fetchProfileUsage,
  fetchSiteProfileBundle,
  formatTokenState,
};
