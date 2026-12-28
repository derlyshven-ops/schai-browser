'use strict';

const PAGE_URL = 'https://schai.ru/persona-gpt?studio=director';
const INSTALL_URL = 'https://www.blender.org/releases/4-5/';
const CHANNELS = Object.freeze({
  capability: 'schai:director-capability',
  render: 'schai:director-render',
  cancel: 'schai:director-cancel',
});
const LIMITS = Object.freeze({
  headYaw: [-65,65], headPitch: [-35,35], lookX: [-1,1], lookY: [-1,1],
  brow: [-1,1], blink: [0,1], smile: [-1,1], leftArm: [0,110],
  rightArm: [0,110], bodyTurn: [-35,35],
});

function isDirectorRoute(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    const queries = [...u.searchParams.entries()];
    return u.origin === 'https://schai.ru' && !u.username && !u.password &&
      u.pathname === '/persona-gpt' && !u.hash &&
      queries.length === 1 && queries[0][0] === 'studio' && queries[0][1] === 'director';
  } catch (_) { return false; }
}

function directorLaunchTarget(value) {
  return value === 'schai://director' ? PAGE_URL : value;
}

function exactObject(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === names.length && names.every((key) => Object.hasOwn(value, key));
}

/** All accepted values are numbers in a fixed schema, never script/path/URL data. */
function normalizeProject(raw) {
  if (!exactObject(raw, ['version','fps','duration','keys']) || raw.version !== 1 ||
      raw.fps !== 24 || !Number.isFinite(raw.duration) || raw.duration < 2 || raw.duration > 10 ||
      !Array.isArray(raw.keys) || raw.keys.length < 1 || raw.keys.length > 60) return null;
  const fields = Object.keys(LIMITS);
  const times = new Set();
  const keys = [];
  for (const row of raw.keys) {
    if (!exactObject(row, ['time','pose']) || !Number.isFinite(row.time) || row.time < 0 ||
        row.time > raw.duration || times.has(row.time) || !exactObject(row.pose, fields)) return null;
    times.add(row.time);
    const pose = {};
    for (const name of fields) {
      const value = row.pose[name];
      const [lo, hi] = LIMITS[name];
      if (!Number.isFinite(value) || value < lo || value > hi) return null;
      pose[name] = value;
    }
    keys.push({ time: row.time, pose });
  }
  keys.sort((a,b) => a.time-b.time);
  return { version: 1, fps: 24, duration: raw.duration, keys };
}

/** Fail closed: senderFrame must exist and be exactly the sender's main frame. */
function trustedDirectorSender(event, tab, activeId, requireActive = false) {
  try {
    const sender = event?.sender;
    const frame = event?.senderFrame;
    return !!(sender && frame && !sender.isDestroyed() && frame === sender.mainFrame &&
      tab?.view?.webContents === sender && !tab.isNtp && !tab.isSystemAgent &&
      !tab.isIncognito && !tab.isMask && (!requireActive || tab.id === activeId) &&
      isDirectorRoute(frame.url) && isDirectorRoute(sender.getURL()));
  } catch (_) { return false; }
}

// Reuse a live editor without reloading its timeline or switching into a private session.
function findDirectorTab(tabs) {
  let live = null, loading = null, deferred = null;
  const newer = (current, tab) => !current || (tab.lastActivation || 0) > (current.lastActivation || 0) ? tab : current;
  for (const tab of tabs) {
    const wc = tab?.view?.webContents;
    if (!tab || tab._closing || tab.isMask || tab.isIncognito || tab.isNtp ||
        tab.isSystemAgent || tab.isMessages || tab.directorFailed) continue;
    if (!wc) {
      if (isDirectorRoute(tab.deferredUrl) && isDirectorRoute(tab.url)) deferred = newer(deferred, tab);
      continue;
    }
    if (wc.isDestroyed() || wc.isCrashed()) continue;
    if (tab.pendingUrl && !isDirectorRoute(tab.pendingUrl)) continue;
    const url = wc.getURL();
    if (isDirectorRoute(url) && tab.directorDocumentId != null && tab.directorDocumentId === wc.id) live = newer(live, tab);
    else if (tab.directorStarting && isDirectorRoute(tab.url) &&
        (!url || url === 'about:blank')) loading = newer(loading, tab);
  }
  return live || loading || deferred;
}

module.exports = { findDirectorTab, PAGE_URL, INSTALL_URL, CHANNELS, LIMITS, isDirectorRoute, directorLaunchTarget, normalizeProject, trustedDirectorSender };
