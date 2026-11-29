'use strict';

/**
 * Persist notification permission decisions per origin.
 * Default policy: allow (and remember). schai.ru auto-granted when authenticated.
 */

const fs = require('fs');
const path = require('path');

const SCHAI_ORIGINS = new Set(['https://schai.ru', 'https://www.schai.ru']);

function storePath(userDataPath) {
  return path.join(userDataPath, 'notification-permissions.json');
}

function emptyStore() {
  return { defaultAllow: true, origins: {} };
}

function loadStore(userDataPath) {
  if (!userDataPath) return emptyStore();
  try {
    const raw = fs.readFileSync(storePath(userDataPath), 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return emptyStore();
    return {
      defaultAllow: data.defaultAllow !== false,
      origins: data.origins && typeof data.origins === 'object' ? data.origins : {},
    };
  } catch {
    return emptyStore();
  }
}

function saveStore(userDataPath, data) {
  const next = {
    defaultAllow: data.defaultAllow !== false,
    origins: data.origins || {},
  };
  if (!userDataPath) return next;
  fs.writeFileSync(storePath(userDataPath), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function isSchaiOrigin(origin) {
  return SCHAI_ORIGINS.has(String(origin || '').toLowerCase());
}

function createNotificationPermissions(userDataPath, { isAuthenticated } = {}) {
  let state = loadStore(userDataPath);

  const persist = () => {
    state = saveStore(userDataPath, state);
    return state;
  };

  function ensureSchaiDefault() {
    if (typeof isAuthenticated === 'function' && !isAuthenticated()) return;
    for (const origin of SCHAI_ORIGINS) {
      if (!state.origins[origin]) {
        state.origins[origin] = {
          permission: 'granted',
          updatedAt: Date.now(),
          label: 'Schai',
          auto: true,
        };
      } else if (state.origins[origin].permission !== 'granted' && state.origins[origin].auto) {
        state.origins[origin].permission = 'granted';
        state.origins[origin].updatedAt = Date.now();
      }
    }
    persist();
  }

  ensureSchaiDefault();

  return {
    getDefaultAllow() {
      return state.defaultAllow !== false;
    },
    setDefaultAllow(allow) {
      state.defaultAllow = !!allow;
      return persist();
    },
    list() {
      ensureSchaiDefault();
      return Object.entries(state.origins)
        .map(([origin, row]) => ({
          origin,
          permission: row.permission === 'denied' ? 'denied' : 'granted',
          updatedAt: row.updatedAt || 0,
          label: row.label || origin,
          auto: !!row.auto,
        }))
        .sort((a, b) => {
          if (isSchaiOrigin(a.origin) !== isSchaiOrigin(b.origin)) {
            return isSchaiOrigin(a.origin) ? -1 : 1;
          }
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
    },
    get(originOrUrl) {
      ensureSchaiDefault();
      const raw = String(originOrUrl || '');
      const origin = raw.includes('://') ? originOf(raw) : raw;
      if (!origin) return state.defaultAllow !== false ? 'granted' : 'prompt';
      if (isSchaiOrigin(origin) && typeof isAuthenticated === 'function' && isAuthenticated()) {
        return 'granted';
      }
      const row = state.origins[origin];
      if (!row) return state.defaultAllow !== false ? 'granted' : 'prompt';
      return row.permission === 'denied' ? 'denied' : 'granted';
    },
    set(originOrUrl, permission, meta = {}) {
      const raw = String(originOrUrl || '');
      const origin = raw.includes('://') ? originOf(raw) : raw;
      if (!origin) return state;
      const perm = permission === 'denied' ? 'denied' : 'granted';
      state.origins[origin] = {
        permission: perm,
        updatedAt: Date.now(),
        label: meta.label || state.origins[origin]?.label || origin,
        auto: !!meta.auto,
      };
      return persist();
    },
    remove(origin) {
      if (!origin || !state.origins[origin]) return state;
      delete state.origins[origin];
      return persist();
    },
    decideRequest(url) {
      ensureSchaiDefault();
      const origin = originOf(url);
      if (!origin) return state.defaultAllow !== false;

      if (isSchaiOrigin(origin) && typeof isAuthenticated === 'function' && isAuthenticated()) {
        if (state.origins[origin]?.permission !== 'granted') {
          this.set(origin, 'granted', { label: 'Schai', auto: true });
        }
        return true;
      }

      const row = state.origins[origin];
      if (row) return row.permission !== 'denied';

      if (state.defaultAllow !== false) {
        this.set(origin, 'granted', { label: origin });
        return true;
      }
      return null; // ask
    },
    refreshAuthDefaults() {
      ensureSchaiDefault();
      return this.list();
    },
  };
}

module.exports = {
  createNotificationPermissions,
  originOf,
  SCHAI_ORIGINS,
};
