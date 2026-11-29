'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

function dataPath(userDataPath, name) {
  return path.join(userDataPath, name);
}

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    /* fallback */
  }
  return fallback;
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

/* ---------- bookmarks ---------- */
const DEFAULT_SCHAI_BOOKMARK_URL = 'https://schai.ru/';

function listBookmarks(userDataPath) {
  return readJson(dataPath(userDataPath, 'bookmarks.json'), { items: [] }).items;
}

/**
 * One-shot: ensure a removable preset bookmark for schai.ru.
 * If the user deletes it, we do not recreate (seeded flag in bookmarks.json).
 */
function ensureDefaultSchaiBookmark(userDataPath) {
  const file = dataPath(userDataPath, 'bookmarks.json');
  const data = readJson(file, { items: [], defaultSchaiSeeded: false });
  if (data.defaultSchaiSeeded) {
    return Array.isArray(data.items) ? data.items : [];
  }
  const items = Array.isArray(data.items) ? data.items.slice() : [];
  const exists = items.some((b) => {
    try {
      return new URL(b.url).hostname.replace(/^www\./, '') === 'schai.ru';
    } catch {
      return String(b.url || '').includes('schai.ru');
    }
  });
  if (!exists) {
    items.unshift({
      id: randomUUID(),
      title: 'Schai',
      url: DEFAULT_SCHAI_BOOKMARK_URL,
      createdAt: new Date().toISOString(),
      preset: true,
    });
  }
  writeJson(file, { items, defaultSchaiSeeded: true });
  return items;
}

function addBookmark(userDataPath, { title, url }) {
  const prev = bookmarksMeta(userDataPath);
  const items = Array.isArray(prev.items) ? prev.items.slice() : [];
  if (items.some((b) => b.url === url)) return items;
  items.unshift({
    id: randomUUID(),
    title: title || url,
    url,
    createdAt: new Date().toISOString(),
  });
  writeJson(dataPath(userDataPath, 'bookmarks.json'), {
    items,
    defaultSchaiSeeded: prev.defaultSchaiSeeded,
  });
  return items;
}

function bookmarksMeta(userDataPath) {
  return readJson(dataPath(userDataPath, 'bookmarks.json'), {
    items: [],
    defaultSchaiSeeded: false,
  });
}

function removeBookmark(userDataPath, id) {
  const prev = bookmarksMeta(userDataPath);
  const data = {
    items: (prev.items || []).filter((b) => b.id !== id),
    defaultSchaiSeeded: prev.defaultSchaiSeeded !== false,
  };
  writeJson(dataPath(userDataPath, 'bookmarks.json'), data);
  return data.items;
}

function renameBookmark(userDataPath, id, title) {
  const name = String(title || '').trim();
  if (!id || !name) return listBookmarks(userDataPath);
  const prev = bookmarksMeta(userDataPath);
  const next = (prev.items || []).map((b) =>
    b.id === id ? { ...b, title: name.slice(0, 120) } : b
  );
  writeJson(dataPath(userDataPath, 'bookmarks.json'), {
    items: next,
    defaultSchaiSeeded: prev.defaultSchaiSeeded,
  });
  return next;
}

function reorderBookmarks(userDataPath, fromId, toId) {
  const prev = bookmarksMeta(userDataPath);
  const items = prev.items || [];
  const from = items.findIndex((b) => b.id === fromId);
  const to = items.findIndex((b) => b.id === toId);
  if (from < 0 || to < 0 || from === to) return items;
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  writeJson(dataPath(userDataPath, 'bookmarks.json'), {
    items: next,
    defaultSchaiSeeded: prev.defaultSchaiSeeded,
  });
  return next;
}

/* ---------- history ---------- */
function listHistory(userDataPath, limit = 200) {
  const items = readJson(dataPath(userDataPath, 'history.json'), { items: [] }).items;
  return items.slice(0, limit);
}

function pushHistory(userDataPath, { title, url }) {
  if (!url || url.startsWith('file:') || url.startsWith('devtools:')) return;
  const data = { items: listHistory(userDataPath, 1000) };
  data.items = data.items.filter((h) => h.url !== url);
  data.items.unshift({
    id: randomUUID(),
    title: title || url,
    url,
    visitedAt: new Date().toISOString(),
  });
  data.items = data.items.slice(0, 500);
  writeJson(dataPath(userDataPath, 'history.json'), data);
}

function clearHistory(userDataPath) {
  writeJson(dataPath(userDataPath, 'history.json'), { items: [] });
}

/* ---------- never-save origins ---------- */
function neverSaveFile(userDataPath) {
  return dataPath(userDataPath, 'passwords-never.json');
}

function listNeverSave(userDataPath) {
  return readJson(neverSaveFile(userDataPath), { origins: [] }).origins;
}

function isNeverSave(userDataPath, origin) {
  if (!origin) return false;
  return listNeverSave(userDataPath).includes(origin);
}

function addNeverSave(userDataPath, origin) {
  if (!origin) return listNeverSave(userDataPath);
  const data = { origins: listNeverSave(userDataPath) };
  if (!data.origins.includes(origin)) data.origins.push(origin);
  writeJson(neverSaveFile(userDataPath), data);
  return data.origins;
}

function removeNeverSave(userDataPath, originOrHost) {
  const needle = String(originOrHost || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
  if (!needle) return listNeverSave(userDataPath);
  const next = listNeverSave(userDataPath).filter((raw) => {
    const host = String(raw || '')
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
    return host !== needle && !host.endsWith('.' + needle) && !needle.endsWith('.' + host);
  });
  writeJson(neverSaveFile(userDataPath), { origins: next });
  return next;
}

/* ---------- downloads ---------- */
function listDownloads(userDataPath) {
  return readJson(dataPath(userDataPath, 'downloads.json'), { items: [] }).items;
}

function pushDownload(userDataPath, item) {
  const data = { items: listDownloads(userDataPath) };
  data.items.unshift({
    id: randomUUID(),
    ...item,
    createdAt: new Date().toISOString(),
  });
  data.items = data.items.slice(0, 200);
  writeJson(dataPath(userDataPath, 'downloads.json'), data);
  return data.items;
}

module.exports = {
  listBookmarks,
  ensureDefaultSchaiBookmark,
  addBookmark,
  removeBookmark,
  renameBookmark,
  reorderBookmarks,
  listHistory,
  pushHistory,
  clearHistory,
  isNeverSave,
  addNeverSave,
  removeNeverSave,
  listNeverSave,
  listDownloads,
  pushDownload,
};
