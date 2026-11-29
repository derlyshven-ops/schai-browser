'use strict';

/**
 * Persist site permission decisions per origin + permission
 * (media, geolocation, display-capture, and other prompted APIs).
 */

const fs = require('fs');
const path = require('path');

function storePath(userDataPath) {
  return path.join(userDataPath, 'site-permissions.json');
}

function loadStore(userDataPath) {
  if (!userDataPath) return { origins: {} };
  try {
    const raw = fs.readFileSync(storePath(userDataPath), 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return { origins: {} };
    return {
      origins: data.origins && typeof data.origins === 'object' ? data.origins : {},
    };
  } catch {
    return { origins: {} };
  }
}

function saveStore(userDataPath, data) {
  const next = { origins: data.origins || {} };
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

function normalizeOrigin(originOrUrl) {
  const raw = String(originOrUrl || '').trim();
  if (!raw) return '';
  return raw.includes('://') ? originOf(raw) : raw;
}

function createSitePermissions(userDataPath) {
  let state = loadStore(userDataPath);

  const persist = () => {
    state = saveStore(userDataPath, state);
    return state;
  };

  return {
    get(originOrUrl, permission) {
      const origin = normalizeOrigin(originOrUrl);
      const perm = String(permission || '');
      if (!origin || !perm) return null;
      const row = state.origins[origin];
      if (!row || typeof row !== 'object') return null;
      const decision = row[perm];
      if (decision === 'granted' || decision === 'denied') return decision;
      return null;
    },
    set(originOrUrl, permission, decision) {
      const origin = normalizeOrigin(originOrUrl);
      const perm = String(permission || '');
      if (!origin || !perm) return state;
      if (!state.origins[origin] || typeof state.origins[origin] !== 'object') {
        state.origins[origin] = {};
      }
      state.origins[origin][perm] = decision === 'denied' ? 'denied' : 'granted';
      state.origins[origin]._updatedAt = Date.now();
      return persist();
    },
    remove(originOrUrl, permission) {
      const origin = normalizeOrigin(originOrUrl);
      if (!origin || !state.origins[origin]) return state;
      if (permission) {
        delete state.origins[origin][permission];
      } else {
        delete state.origins[origin];
      }
      return persist();
    },
  };
}

module.exports = {
  createSitePermissions,
  originOf,
};
