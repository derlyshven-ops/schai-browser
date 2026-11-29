'use strict';

const { schaiFetch } = require('./agent/http-fetch');
const { loadTokens } = require('./agent/auth');
const { loadConfig, saveConfig } = require('./agent/config');

const POLL_URL = 'https://schai.ru/api/desktop/notifications/poll';
const POLL_INTERVAL_MS = 60_000;

let timer = null;
let inFlight = false;

function absUrl(relativeOrAbsolute) {
  const raw = String(relativeOrAbsolute || '').trim();
  if (!raw) return 'https://schai.ru/';
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://schai.ru${raw.startsWith('/') ? raw : `/${raw}`}`;
}

async function pollOnce({ userDataPath, onNotification, getAccessToken }) {
  if (inFlight) return;
  inFlight = true;
  try {
    const accessToken =
      typeof getAccessToken === 'function'
        ? getAccessToken()
        : loadTokens(userDataPath)?.access_token;
    if (!accessToken) return;

    const cfg = loadConfig(userDataPath);
    const since = Math.max(0, Math.floor(Number(cfg.desktopNotifyPollSince || 0) || 0));

    const res = await schaiFetch(`${POLL_URL}?since=${since}&limit=20`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return;

    const json = await res.json().catch(() => null);
    const items = Array.isArray(json?.items) ? json.items : [];
    let cursor = since;

    for (const item of items) {
      const id = Math.floor(Number(item?.id || 0));
      if (id > cursor) cursor = id;
      if (typeof onNotification === 'function') {
        onNotification({
          title: item.title,
          body: item.body,
          url: absUrl(item.url),
          tag: item.tag,
        });
      }
    }

    const nextCursor = Math.max(since, Math.floor(Number(json?.cursor || 0) || 0), cursor);
    if (nextCursor > since) {
      saveConfig(userDataPath, { desktopNotifyPollSince: nextCursor });
    }
  } catch (_) {
    /* transient network — retry on next tick */
  } finally {
    inFlight = false;
  }
}

function startDesktopNotificationPoll({ userDataPath, onNotification, getAccessToken }) {
  stopDesktopNotificationPoll();
  const ctx = { userDataPath, onNotification, getAccessToken };
  void pollOnce(ctx);
  timer = setInterval(() => void pollOnce(ctx), POLL_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

function stopDesktopNotificationPoll() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { startDesktopNotificationPoll, stopDesktopNotificationPoll, pollOnce };
