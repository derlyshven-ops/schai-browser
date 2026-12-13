'use strict';

const { saveTokens, loadTokens, clearTokens } = require('./auth');
const { saveConfig, loadConfig } = require('./config');
const {
  ensurePersonaApiKey,
  supabaseRefresh,
  supabasePasswordLogin,
  fetchProfileUsage,
  fetchSiteProfileBundle,
  personaStats,
  formatTokenState,
  personaMe,
} = require('./schai-api');

const EXTRACT_SESSION_SCRIPT = `(() => {
  try {
    const raw = localStorage.getItem('sb-schsocial-auth');
    let session = null;
    if (raw) {
      const parsed = JSON.parse(raw);
      session = parsed?.currentSession || parsed?.session || parsed;
    }
    const email = String(session?.user?.email || '').trim().toLowerCase();
    const userId = String(session?.user?.id || '').trim();
    let apiKey = null;
    if (userId) apiKey = localStorage.getItem('personaApiKey:user:' + userId);
    if (!apiKey && email) apiKey = localStorage.getItem('personaApiKey:email:' + email);
    if (!apiKey) apiKey = localStorage.getItem('personaApiKey');
    return {
      access_token: session?.access_token || null,
      refresh_token: session?.refresh_token || null,
      expires_at: session?.expires_at || null,
      expires_in: session?.expires_in || null,
      email: email || null,
      user_id: userId || null,
      api_key: apiKey || null,
      display_name: session?.user?.user_metadata?.display_name || session?.user?.user_metadata?.full_name || null,
      username:
        session?.user?.user_metadata?.username ||
        session?.user?.user_metadata?.preferred_username ||
        session?.user?.user_metadata?.user_name ||
        null,
      // Metadata avatar is often stale OAuth; chrome prefers profiles.avatar_url.
      avatar_url:
        session?.user?.user_metadata?.avatar_url ||
        session?.user?.user_metadata?.picture ||
        session?.user?.user_metadata?.avatar ||
        null,
    };
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
})()`;

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function userIdFromJwt(accessToken) {
  try {
    const payload = JSON.parse(
      Buffer.from(String(accessToken || '').split('.')[1], 'base64url').toString('utf8')
    );
    return String(payload?.sub || '').trim() || null;
  } catch {
    return null;
  }
}

function avatarOwnsUserId(avatarUrl, userId) {
  const uid = String(userId || '').toLowerCase();
  const url = String(avatarUrl || '');
  if (!uid || !url) return true;
  const matches = url.match(new RegExp(UUID_RE.source, 'gi')) || [];
  if (!matches.length) return true; // external hosts (VK, etc.) — OK
  return matches.some((m) => m.toLowerCase() === uid);
}

/**
 * Drop chrome avatar that belonged to another user (legacy DOM scrape poison).
 * Returns true if config was changed.
 */
function migrateStaleProfileAvatar(userDataPath, authUserId) {
  const cfg = loadConfig(userDataPath);
  const patch = {};
  let changed = false;

  if (cfg.profileUrl && /\/(?:u|user)\//i.test(String(cfg.profileUrl))) {
    patch.profileUrl = 'https://schai.ru/profile';
    changed = true;
  }

  const cachedUid = String(cfg.profileUserId || '').trim();
  const authUid = String(authUserId || '').trim();
  const avatar = String(cfg.profileAvatar || '').trim();

  const userMismatch = !!(authUid && cachedUid && cachedUid !== authUid);
  const foreignAvatar = !!(authUid && avatar && !avatarOwnsUserId(avatar, authUid));
  const orphanAvatar = !!(avatar && !cachedUid && authUid && foreignAvatar);

  if (userMismatch || foreignAvatar || orphanAvatar) {
    patch.profileAvatar = '';
    changed = true;
  }
  if (authUid && cachedUid !== authUid) {
    patch.profileUserId = authUid;
    changed = true;
  }

  if (changed) saveConfig(userDataPath, patch);
  return changed;
}

async function extractSessionFromWebContents(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return null;
  try {
    const url = webContents.getURL?.() || '';
    if (!/schai\.ru/i.test(url) && !url.startsWith('https://schai.ru')) {
      // still try — partition may share storage after navigation
    }
    const data = await webContents.executeJavaScript(EXTRACT_SESSION_SCRIPT, true);
    if (!data || data.error || !data.access_token) return null;
    return data;
  } catch (_) {
    return null;
  }
}

/**
 * Pull Supabase + Persona keys from open schai.ru tabs into desktop secure store.
 * Does not trust metadata avatar as final chrome identity — getUsageSnapshot overwrites.
 */
async function syncSessionFromBrowser({ userDataPath, listWebContents }) {
  const contents = typeof listWebContents === 'function' ? listWebContents() : [];
  let extracted = null;
  for (const wc of contents) {
    extracted = await extractSessionFromWebContents(wc);
    if (extracted?.access_token) break;
  }
  if (!extracted?.access_token) {
    return { ok: false, reason: 'not_logged_in', tokens: loadTokens(userDataPath) };
  }

  let apiKey = extracted.api_key || loadTokens(userDataPath)?.api_key || loadConfig(userDataPath).apiKey || '';
  if (!apiKey && extracted.email) {
    try {
      const provisioned = await ensurePersonaApiKey({
        email: extracted.email,
        name: extracted.display_name,
        accessToken: extracted.access_token,
      });
      apiKey = provisioned.api_key;
    } catch (err) {
      return {
        ok: false,
        reason: 'persona_key',
        error: String(err.message || err),
        tokens: loadTokens(userDataPath),
      };
    }
  }

  const userId = extracted.user_id || userIdFromJwt(extracted.access_token);
  const tokens = {
    access_token: extracted.access_token,
    refresh_token: extracted.refresh_token || null,
    expires_at: extracted.expires_at || null,
    expires_in: extracted.expires_in || null,
    api_key: apiKey || null,
    email: extracted.email || null,
    user_id: userId || null,
    source: 'browser',
    synced_at: Date.now(),
  };
  saveTokens(userDataPath, tokens);
  const cfgPatch = {};
  if (extracted.email) {
    cfgPatch.authEmail = extracted.email;
    cfgPatch.profileName = extracted.display_name || extracted.email;
  }
  if (apiKey) cfgPatch.apiKey = apiKey;
  if (userId) cfgPatch.profileUserId = userId;
  if (extracted.display_name) cfgPatch.profileName = extracted.display_name;
  if (extracted.username) cfgPatch.profileUsername = extracted.username;
  // Only seed avatar from session metadata when chrome has none yet.
  // profiles.avatar_url (via getUsageSnapshot) is the source of truth for schai.ru "me".
  const cfg = loadConfig(userDataPath);
  if (extracted.avatar_url && !cfg.profileAvatar) {
    cfgPatch.profileAvatar = extracted.avatar_url;
  }
  if (Object.keys(cfgPatch).length) saveConfig(userDataPath, cfgPatch);
  migrateStaleProfileAvatar(userDataPath, userId);
  return { ok: true, tokens };
}

async function ensureFreshTokens(userDataPath) {
  let tokens = loadTokens(userDataPath);
  if (!tokens?.access_token && !tokens?.api_key) return null;

  if (tokens.access_token && !tokens.user_id) {
    const uid = userIdFromJwt(tokens.access_token);
    if (uid) {
      tokens = { ...tokens, user_id: uid };
      saveTokens(userDataPath, tokens);
    }
  }

  const expiresAt = Number(tokens.expires_at || 0);
  // expires_at may be unix seconds
  const expMs = expiresAt > 1e12 ? expiresAt : expiresAt * 1000;
  const needsRefresh =
    tokens.refresh_token && expMs && Date.now() > expMs - 60_000;

  if (needsRefresh) {
    try {
      const refreshed = await supabaseRefresh(tokens.refresh_token);
      tokens = {
        ...tokens,
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token || tokens.refresh_token,
        expires_at: refreshed.expires_at || null,
        expires_in: refreshed.expires_in || null,
        email: refreshed.email || tokens.email,
        user_id: refreshed.user?.id || tokens.user_id || userIdFromJwt(refreshed.access_token),
        synced_at: Date.now(),
      };
      saveTokens(userDataPath, tokens);
    } catch (_) {
      /* keep old token; caller may re-sync from browser */
    }
  }

  if (!tokens.api_key && tokens.email) {
    try {
      const provisioned = await ensurePersonaApiKey({
        email: tokens.email,
        accessToken: tokens.access_token,
      });
      tokens.api_key = provisioned.api_key;
      saveTokens(userDataPath, tokens);
      saveConfig(userDataPath, { apiKey: provisioned.api_key });
    } catch (_) {
      /* classic chat may still work with Bearer alone once linked */
    }
  }

  return tokens;
}

async function loginWithSitePassword(userDataPath, email, password) {
  const session = await supabasePasswordLogin(email, password);
  let apiKey = null;
  try {
    const provisioned = await ensurePersonaApiKey({
      email: session.email || email,
      name: session.user?.user_metadata?.display_name,
      accessToken: session.access_token,
    });
    apiKey = provisioned.api_key;
  } catch (_) {
    apiKey = null;
  }
  const userId = session.user?.id || userIdFromJwt(session.access_token);
  const tokens = {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at || null,
    expires_in: session.expires_in || null,
    api_key: apiKey,
    email: session.email || email,
    user_id: userId || null,
    source: 'password',
    synced_at: Date.now(),
  };
  saveTokens(userDataPath, tokens);
  saveConfig(userDataPath, {
    authEmail: tokens.email,
    apiKey: apiKey || undefined,
    profileUserId: userId || '',
    profileAvatar: '',
  });
  return tokens;
}

async function getUsageSnapshot(userDataPath) {
  const tokens = await ensureFreshTokens(userDataPath);
  if (!tokens?.access_token && !tokens?.api_key) {
    return { ...formatTokenState(null, null), authed: false, email: null };
  }

  const userId = tokens.user_id || userIdFromJwt(tokens.access_token);
  if (userId && tokens.user_id !== userId) {
    tokens.user_id = userId;
    try {
      saveTokens(userDataPath, tokens);
    } catch (_) {
      /* ignore */
    }
  }

  migrateStaleProfileAvatar(userDataPath, userId);

  let profile = null;
  let stats = null;
  try {
    profile = await fetchProfileUsage({
      accessToken: tokens.access_token,
      userId,
    });
  } catch (_) {
    profile = null;
  }

  // Prefer site bundle (exact same avatar as /profile and /user/<username> UI).
  const usernameCandidates = [
    profile?.username,
    tokens.username,
    loadConfig(userDataPath).profileUsername,
  ]
    .map((x) => String(x || '').trim())
    .filter(Boolean);
  for (const username of [...new Set(usernameCandidates)]) {
    try {
      const bundled = await fetchSiteProfileBundle({
        username,
        accessToken: tokens.access_token,
      });
      if (bundled?.avatar_url || bundled?.username) {
        profile = {
          ...(profile || {}),
          avatar_url: bundled.avatar_url || profile?.avatar_url,
          display_name: bundled.display_name || profile?.display_name,
          username: bundled.username || username || profile?.username,
          id: bundled.id || profile?.id,
        };
        break;
      }
    } catch (_) {
      /* try next candidate */
    }
  }

  try {
    if (tokens.api_key || tokens.access_token) {
      stats = await personaStats({
        apiKey: tokens.api_key,
        accessToken: tokens.access_token,
      });
    }
  } catch (_) {
    stats = null;
  }
  try {
    if (!profile && (tokens.api_key || tokens.access_token)) {
      const me = await personaMe({
        apiKey: tokens.api_key,
        accessToken: tokens.access_token,
      });
      if (me) {
        profile = {
          ...(profile || {}),
          email: me.email,
          display_name: me.name,
          is_whitelist: me.is_whitelist,
          role: me.is_admin ? 'admin' : null,
        };
      }
    }
  } catch (_) {
    /* ignore */
  }

  const state = formatTokenState(profile, stats);
  const avatar = String(
    profile?.avatar_url || profile?.avatar || profile?.photo_url || ''
  ).trim();
  const displayName =
    profile?.display_name ||
    profile?.username ||
    profile?.email ||
    tokens.email ||
    null;

  const patch = {
    profileUrl: 'https://schai.ru/profile',
  };
  if (userId) patch.profileUserId = userId;
  if (displayName) patch.profileName = displayName;
  if (profile?.username) patch.profileUsername = String(profile.username);

  // Always bind chrome avatar to auth profile when we have a row.
  // If profiles returned but avatar empty — clear poison instead of keeping scrape.
  if (profile) {
    patch.profileAvatar = avatar;
  } else if (avatar) {
    patch.profileAvatar = avatar;
  }

  try {
    saveConfig(userDataPath, patch);
  } catch (_) {
    /* ignore */
  }

  return {
    ...state,
    email: tokens.email || profile?.email || null,
    authed: !!(tokens.access_token || tokens.api_key),
    avatar: avatar || null,
    displayName,
    userId: userId || null,
    username: profile?.username || null,
  };
}

function logoutDesktop(userDataPath) {
  clearTokens(userDataPath);
  saveConfig(userDataPath, {
    apiKey: '',
    profileAvatar: '',
    profileName: '',
    profileUsername: '',
    profileUserId: '',
    profileUrl: 'https://schai.ru/profile',
  });
}

/** Подключён ли движок «Schai Cursor» у вошедшего аккаунта (строка «Schai Cursor» в списке моделей). */
let cursorEngineCache = { at: 0, key: '', value: false };
async function cursorEngineAvailable(userDataPath) {
  try {
    const tokens = await ensureFreshTokens(userDataPath);
    if (!tokens?.access_token) return false;
    const key = String(tokens.user_id || userIdFromJwt(tokens.access_token) || '');
    if (key && cursorEngineCache.key === key && Date.now() - cursorEngineCache.at < (cursorEngineCache.value ? 600000 : 30000)) return cursorEngineCache.value;
    const res = await require('./http-fetch').schaiFetch('https://schai.ru/api/cursor/engine', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    const data = res.ok ? await res.json().catch(() => null) : null;
    const value = Boolean(data?.status?.allowed && data?.status?.connected);
    if (res.ok && data?.status) cursorEngineCache = { at: Date.now(), key, value };
    return value;
  } catch (_) {
    return false;
  }
}

/** Подключён ли бот-делегат корпоративного портала (есть диалог с @delegat в мессенджере). */
async function delegatAvailable(userDataPath) {
  try {
    const tokens = await ensureFreshTokens(userDataPath);
    if (!tokens?.access_token) return false;
    const userId = String(tokens.user_id || userIdFromJwt(tokens.access_token) || '');
    const { delegatStatus } = require('./delegat');
    return (await delegatStatus({ accessToken: tokens.access_token, userId })).linked;
  } catch (_) {
    return false;
  }
}

module.exports = {
  cursorEngineAvailable,
  delegatAvailable,
  extractSessionFromWebContents,
  syncSessionFromBrowser,
  ensureFreshTokens,
  loginWithSitePassword,
  getUsageSnapshot,
  logoutDesktop,
  migrateStaleProfileAvatar,
  userIdFromJwt,
};
