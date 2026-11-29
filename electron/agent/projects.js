'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { loadConfig, saveConfig } = require('./config');

const MAX_PROJECTS = 60;

function storePath(userDataPath) {
  return path.join(userDataPath, 'agent-projects.json');
}

function now() {
  return Date.now();
}

function newId(prefix = 'proj') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function emptyStore() {
  return { version: 1, activeId: null, projects: [] };
}

function loadStore(userDataPath) {
  try {
    const raw = fs.readFileSync(storePath(userDataPath), 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.projects)) return emptyStore();
    return {
      version: 1,
      activeId: data.activeId || null,
      projects: data.projects,
    };
  } catch {
    return emptyStore();
  }
}

function saveStore(userDataPath, store) {
  const next = {
    version: 1,
    activeId: store.activeId || null,
    projects: (store.projects || []).slice(0, MAX_PROJECTS),
  };
  fs.mkdirSync(userDataPath, { recursive: true });
  fs.writeFileSync(storePath(userDataPath), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function publicProject(p) {
  if (!p) return null;
  return {
    id: p.id,
    name: p.name || 'Проект',
    type: p.type === 'ssh' ? 'ssh' : 'local',
    path: p.path || '',
    hostId: p.hostId || '',
    remotePath: p.remotePath || '.',
    createdAt: p.createdAt || 0,
    updatedAt: p.updatedAt || 0,
  };
}

function slugName(name) {
  let slug = String(name || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug) slug = `schai-project-${Date.now().toString(36)}`;
  return slug;
}

function ensureSeeded(userDataPath) {
  const store = loadStore(userDataPath);
  if (store.projects.length) {
    if (!store.activeId || !store.projects.some((p) => p.id === store.activeId)) {
      store.activeId = store.projects[0].id;
      saveStore(userDataPath, store);
    }
    return store;
  }
  const cfg = loadConfig(userDataPath);
  const ws = cfg.workspace || path.join(os.homedir(), 'Desktop');
  const proj = {
    id: newId('proj'),
    name: path.basename(ws) || 'Desktop',
    type: 'local',
    path: ws,
    hostId: '',
    remotePath: '.',
    createdAt: now(),
    updatedAt: now(),
  };
  store.projects = [proj];
  store.activeId = proj.id;
  saveStore(userDataPath, store);
  return store;
}

function listProjects(userDataPath) {
  const store = ensureSeeded(userDataPath);
  const items = [...store.projects]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map(publicProject);
  return { activeId: store.activeId, projects: items };
}

function getProject(userDataPath, id) {
  const store = ensureSeeded(userDataPath);
  const proj = store.projects.find((p) => p.id === id) || null;
  return publicProject(proj);
}

function getActiveProject(userDataPath) {
  const store = ensureSeeded(userDataPath);
  const proj =
    store.projects.find((p) => p.id === store.activeId) || store.projects[0] || null;
  return publicProject(proj);
}

function setActiveProject(userDataPath, id) {
  const store = ensureSeeded(userDataPath);
  const proj = store.projects.find((p) => p.id === id);
  if (!proj) throw new Error('Проект не найден');
  store.activeId = id;
  proj.updatedAt = now();
  saveStore(userDataPath, store);
  if (proj.type !== 'ssh' && proj.path) {
    saveConfig(userDataPath, { workspace: proj.path });
  }
  return publicProject(proj);
}

function addLocalProject(userDataPath, dirPath, name) {
  const abs = path.resolve(String(dirPath || ''));
  if (!abs || !fs.existsSync(abs)) throw new Error('Папка не найдена');
  const store = ensureSeeded(userDataPath);
  const existing = store.projects.find(
    (p) => p.type === 'local' && path.resolve(p.path || '') === abs
  );
  if (existing) {
    store.activeId = existing.id;
    existing.updatedAt = now();
    saveStore(userDataPath, store);
    saveConfig(userDataPath, { workspace: abs });
    return publicProject(existing);
  }
  const proj = {
    id: newId('proj'),
    name: name || path.basename(abs) || 'Проект',
    type: 'local',
    path: abs,
    hostId: '',
    remotePath: '.',
    createdAt: now(),
    updatedAt: now(),
  };
  store.projects.unshift(proj);
  store.activeId = proj.id;
  saveStore(userDataPath, store);
  saveConfig(userDataPath, { workspace: abs });
  return publicProject(proj);
}

function createLocalFolderProject(userDataPath, { name, parentPath } = {}) {
  const parent = path.resolve(
    parentPath || path.join(os.homedir(), 'Desktop')
  );
  fs.mkdirSync(parent, { recursive: true });
  const folderName = slugName(name);
  let dir = path.join(parent, folderName);
  if (fs.existsSync(dir)) {
    dir = path.join(parent, `${folderName}-${Date.now().toString(36)}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  return addLocalProject(userDataPath, dir, folderName);
}

function addSshProject(userDataPath, { hostId, name, remotePath } = {}) {
  if (!hostId) throw new Error('Нужен SSH hostId');
  const store = ensureSeeded(userDataPath);
  const existing = store.projects.find(
    (p) => p.type === 'ssh' && p.hostId === hostId && (p.remotePath || '.') === (remotePath || '.')
  );
  if (existing) {
    store.activeId = existing.id;
    existing.updatedAt = now();
    if (name) existing.name = name;
    saveStore(userDataPath, store);
    return publicProject(existing);
  }
  const proj = {
    id: newId('proj'),
    name: name || `SSH ${hostId}`,
    type: 'ssh',
    path: '',
    hostId: String(hostId),
    remotePath: remotePath || '.',
    createdAt: now(),
    updatedAt: now(),
  };
  store.projects.unshift(proj);
  store.activeId = proj.id;
  saveStore(userDataPath, store);
  return publicProject(proj);
}

function renameProject(userDataPath, id, name) {
  const store = ensureSeeded(userDataPath);
  const proj = store.projects.find((p) => p.id === id);
  if (!proj) throw new Error('Проект не найден');
  proj.name = String(name || '').trim() || proj.name;
  proj.updatedAt = now();
  saveStore(userDataPath, store);
  return publicProject(proj);
}

function removeProject(userDataPath, id) {
  const store = ensureSeeded(userDataPath);
  store.projects = store.projects.filter((p) => p.id !== id);
  if (store.activeId === id) {
    store.activeId = store.projects[0]?.id || null;
  }
  if (!store.projects.length) {
    saveStore(userDataPath, emptyStore());
    return listProjects(userDataPath);
  }
  saveStore(userDataPath, store);
  const active = store.projects.find((p) => p.id === store.activeId);
  if (active?.type === 'local' && active.path) {
    saveConfig(userDataPath, { workspace: active.path });
  }
  return listProjects(userDataPath);
}

module.exports = {
  listProjects,
  getProject,
  getActiveProject,
  setActiveProject,
  addLocalProject,
  createLocalFolderProject,
  addSshProject,
  renameProject,
  removeProject,
  ensureSeeded,
};
