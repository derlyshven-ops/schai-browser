'use strict';

/**
 * Chrome-extension manager for Schai web session.
 * Electron supports a subset of Chrome APIs; only unpacked extensions.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const { withTimeout } = require('./chrome-webstore');

const DANGEROUS_PERMISSIONS = new Set([
  'debugger',
  'nativeMessaging',
  'proxy',
  'webRequest',
  'webRequestBlocking',
  'declarativeNetRequest',
  'declarativeNetRequestWithHostAccess',
  'cookies',
  'history',
  'tabs',
  'webNavigation',
  'management',
  'clipboardRead',
  'clipboardWrite',
  'geolocation',
  'unlimitedStorage',
  '<all_urls>',
]);

/** Cloudflare Turnstile breaks when Claude extension injects into oauth/cdn-cgi frames. */
const CLAUDE_CF_SCRIPT_EXCLUDES = Object.freeze([
  '*://claude.ai/oauth/*',
  '*://*.claude.ai/oauth/*',
  '*://claude.ai/cdn-cgi/*',
  '*://*.claude.ai/cdn-cgi/*',
  '*://claude.ai/login*',
  '*://*.claude.ai/login*',
  '*://challenges.cloudflare.com/*',
  '*://*.cloudflare.com/cdn-cgi/*',
]);

/** `<all_urls>` scripts must not double-inject on claude.ai — script[0] already covers it. */
const CLAUDE_ALL_URLS_SCRIPT_EXCLUDES = Object.freeze([
  '*://claude.ai/*',
  '*://*.claude.ai/*',
]);

function isClaudeExtensionItem(item, manifest) {
  const name = String(item?.name || manifest?.name || '');
  const storeId = String(item?.storeId || '').toLowerCase();
  return /claude/i.test(name) || storeId === 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
}

function patchClaudeManifestForCloudflare(manifest) {
  if (!manifest || !Array.isArray(manifest.content_scripts)) return false;
  let changed = false;
  for (const cs of manifest.content_scripts) {
    if (!cs || !Array.isArray(cs.matches)) continue;
    const prev = Array.isArray(cs.exclude_matches) ? cs.exclude_matches.slice() : [];
    const next = [...prev];
    for (const pattern of CLAUDE_CF_SCRIPT_EXCLUDES) {
      if (!next.includes(pattern)) next.push(pattern);
    }
    const isAllUrls = cs.matches.some((m) => m === '<all_urls>' || m === '*://*/*');
    if (isAllUrls) {
      for (const pattern of CLAUDE_ALL_URLS_SCRIPT_EXCLUDES) {
        if (!next.includes(pattern)) next.push(pattern);
      }
    }
    if (next.length !== prev.length) {
      cs.exclude_matches = next;
      changed = true;
    }
  }
  return changed;
}

function patchClaudeExtensionDir(extPath) {
  if (!extPath || !fs.existsSync(extPath)) return false;
  const manifestFile = path.join(extPath, 'manifest.json');
  if (!fs.existsSync(manifestFile)) return false;
  let manifest;
  try {
    manifest = readManifest(extPath);
  } catch (_) {
    return false;
  }
  if (!isClaudeExtensionItem(null, manifest)) return false;
  if (!patchClaudeManifestForCloudflare(manifest)) return false;
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return true;
}

function registryPath(userDataPath) {
  return path.join(userDataPath, 'extensions.json');
}

function extensionsRoot(userDataPath) {
  return path.join(userDataPath, 'extensions');
}

function readRegistry(userDataPath) {
  try {
    if (fs.existsSync(registryPath(userDataPath))) {
      return JSON.parse(fs.readFileSync(registryPath(userDataPath), 'utf8'));
    }
  } catch (_) {
    /* empty */
  }
  return { items: [] };
}

function writeRegistry(userDataPath, data) {
  fs.writeFileSync(registryPath(userDataPath), JSON.stringify(data, null, 2), 'utf8');
}

function readManifest(dir) {
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) {
    throw new Error('В папке нет manifest.json — это не расширение Chrome');
  }
  const raw = fs.readFileSync(manifestFile, 'utf8');
  // Strip UTF-8 BOM
  const json = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!json.name || !json.manifest_version) {
    throw new Error('Некорректный manifest.json');
  }
  return json;
}

function collectPermissions(manifest) {
  const perms = new Set();
  for (const p of manifest.permissions || []) perms.add(String(p));
  for (const p of manifest.optional_permissions || []) perms.add(String(p));
  for (const p of manifest.host_permissions || []) perms.add(String(p));
  if (manifest.content_scripts) {
    for (const cs of manifest.content_scripts) {
      for (const m of cs.matches || []) perms.add(String(m));
    }
  }
  return [...perms];
}

function analyzePermissions(permissions) {
  const dangerous = permissions.filter(
    (p) =>
      DANGEROUS_PERMISSIONS.has(p) ||
      p === '<all_urls>' ||
      p === '*://*/*' ||
      /^\*:\/\//.test(p)
  );
  return {
    permissions,
    dangerous,
    risk: dangerous.length >= 3 ? 'high' : dangerous.length ? 'medium' : 'low',
  };
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (entry.isSymbolicLink()) {
      throw new Error('Символические ссылки в расширениях запрещены');
    }
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function validateExtensionTree(root, maxFiles = 5000, maxBytes = 100 * 1024 * 1024) {
  let files = 0;
  let bytes = 0;
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Символические ссылки в расширениях запрещены');
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Выход за каталог расширения');
      if (entry.isDirectory()) {
        walk(full);
      } else {
        files += 1;
        bytes += fs.statSync(full).size;
        if (files > maxFiles || bytes > maxBytes) {
          throw new Error('Расширение превышает лимит 5000 файлов / 100 МБ');
        }
      }
    }
  }
  walk(root);
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function extractCrxPayload(crxPath, zipPath) {
  const data = fs.readFileSync(crxPath);
  if (data.length < 16 || data.subarray(0, 4).toString('ascii') !== 'Cr24') {
    throw new Error('Некорректный CRX-файл');
  }
  const version = data.readUInt32LE(4);
  let offset;
  if (version === 2) {
    offset = 16 + data.readUInt32LE(8) + data.readUInt32LE(12);
  } else if (version === 3) {
    offset = 12 + data.readUInt32LE(8);
  } else {
    throw new Error(`Версия CRX ${version} не поддерживается`);
  }
  if (
    offset < 0 ||
    offset + 4 > data.length ||
    data[offset] !== 0x50 ||
    data[offset + 1] !== 0x4b
  ) {
    throw new Error('В CRX не найден ZIP-пакет расширения');
  }
  fs.writeFileSync(zipPath, data.subarray(offset));
}

async function unzipTo(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    const safeZip = zipPath.replace(/'/g, "''");
    const safeDest = destDir.replace(/'/g, "''");
    const command = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$dest=[IO.Path]::GetFullPath('${safeDest}')`,
      `$zip=[IO.Compression.ZipFile]::OpenRead('${safeZip}')`,
      '$count=0; $total=0',
      'try { foreach($e in $zip.Entries) {',
      '  $count++; $total += $e.Length',
      '  if($count -gt 5000 -or $total -gt 104857600) { throw "ZIP too large" }',
      '  $target=[IO.Path]::GetFullPath([IO.Path]::Combine($dest,$e.FullName))',
      '  if(-not $target.StartsWith($dest + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw "ZIP path traversal" }',
      '} } finally { $zip.Dispose() }',
      `Expand-Archive -LiteralPath '${safeZip}' -DestinationPath '${safeDest}' -Force`,
    ].join('; ');
    const ps = [
      '-NoProfile',
      '-Command',
      command,
    ];
    await execFileAsync('powershell.exe', ps, { windowsHide: true, timeout: 30000 });
  } else {
    await execFileAsync('unzip', ['-o', zipPath, '-d', destDir], { timeout: 30000 });
  }
}

function findManifestDir(root) {
  const direct = path.join(root, 'manifest.json');
  if (fs.existsSync(direct)) return root;
  const entries = fs.readdirSync(root, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const sub = path.join(root, e.name);
    if (fs.existsSync(path.join(sub, 'manifest.json'))) return sub;
  }
  throw new Error('В архиве не найден manifest.json');
}

function findByStoreId(reg, storeId) {
  const id = String(storeId || '').toLowerCase();
  if (!/^[a-p]{32}$/.test(id)) return null;
  return (reg.items || []).find((x) => String(x.storeId || '').toLowerCase() === id) || null;
}

function publicItem(item, loadedMap) {
  const loaded =
    loadedMap?.get(item.chromeId) ||
    loadedMap?.get(item.id) ||
    [...(loadedMap?.values?.() || [])].find((e) => e.path === item.path);
  return {
    id: item.id,
    chromeId: item.chromeId || loaded?.id || '',
    storeId: item.storeId || '',
    name: item.name,
    version: item.version,
    description: item.description || '',
    enabled: !!item.enabled,
    manifestVersion: item.manifestVersion,
    permissions: item.permissions || [],
    dangerous: item.dangerous || [],
    risk: item.risk || 'low',
    loaded: !!loaded,
    path: item.path,
    pinnedToolbar: item.pinnedToolbar !== false && (item.pinnedToolbar === true || /browsec|vpn/i.test(String(item.name || ''))),
  };
}

function listExtensions(userDataPath, ses) {
  const reg = readRegistry(userDataPath);
  const loadedMap = new Map();
  try {
    const api = ses?.extensions || ses;
    const all = api?.getAllExtensions?.() || [];
    for (const ext of all) {
      loadedMap.set(ext.id, ext);
    }
  } catch (_) {
    /* ignore */
  }
  return reg.items.map((i) => publicItem(i, loadedMap));
}

/** Raw registry rows (for toolbar pin flags / paths). */
function listRegistryItems(userDataPath) {
  return readRegistry(userDataPath).items || [];
}

function setPinnedToolbar(userDataPath, id, pinned) {
  const reg = readRegistry(userDataPath);
  const item = reg.items.find((x) => x.id === id);
  if (!item) return listExtensions(userDataPath, null);
  item.pinnedToolbar = !!pinned;
  writeRegistry(userDataPath, reg);
  return reg.items;
}

async function loadOne(ses, item) {
  if (!item.enabled) return null;
  if (!fs.existsSync(item.path)) {
    throw new Error(`Папка расширения не найдена: ${item.name}`);
  }
  if (isClaudeExtensionItem(item)) {
    try {
      patchClaudeExtensionDir(item.path);
    } catch (_) {
      /* ignore */
    }
  }
  const api = ses.extensions || ses;
  const loaded = await withTimeout(
    api.loadExtension(item.path, { allowFileAccess: false }),
    20000,
    'Загрузка расширения зависла (loadExtension)'
  );
  return loaded;
}

async function unloadOne(ses, extensionId) {
  try {
    const api = ses.extensions || ses;
    if (api.removeExtension) api.removeExtension(extensionId);
  } catch (_) {
    /* ignore */
  }
}

async function reloadAll(userDataPath, ses) {
  const reg = readRegistry(userDataPath);
  const results = [];
  // Unload current
  try {
    const api = ses.extensions || ses;
    let isGcmHelperExtension = () => false;
    try {
      ({ isGcmHelperExtension } = require('./gcm-sender'));
    } catch (_) {
      /* optional */
    }
    for (const ext of api.getAllExtensions?.() || []) {
      if (isGcmHelperExtension(ext)) continue;
      try {
        api.removeExtension(ext.id);
      } catch (_) {
        /* ignore */
      }
    }
  } catch (_) {
    /* ignore */
  }

  for (const item of reg.items) {
    if (!item.enabled) {
      results.push({ id: item.id, ok: true, skipped: true });
      continue;
    }
    try {
      const loaded = await loadOne(ses, item);
      // Electron assigns its own id — store chrome id if present
      if (loaded?.id && loaded.id !== item.id) {
        item.chromeId = loaded.id;
      }
      results.push({ id: item.id, ok: true, chromeId: loaded?.id });
    } catch (err) {
      results.push({ id: item.id, ok: false, error: String(err.message || err) });
    }
  }
  writeRegistry(userDataPath, reg);
  return results;
}

async function installFromPath(userDataPath, ses, sourcePath, { enable = true, storeId = '' } = {}) {
  const normalizedStoreId = /^[a-p]{32}$/i.test(String(storeId || ''))
    ? String(storeId).toLowerCase()
    : '';
  if (normalizedStoreId) {
    const existingReg = readRegistry(userDataPath);
    const existing = findByStoreId(existingReg, normalizedStoreId);
    if (existing && fs.existsSync(existing.path)) {
      if (enable && !existing.enabled) {
        existing.enabled = true;
        writeRegistry(userDataPath, existingReg);
        try {
          const loaded = await loadOne(ses, existing);
          existing.chromeId = loaded?.id;
          writeRegistry(userDataPath, existingReg);
        } catch (err) {
          existing.enabled = false;
          existing.lastError = String(err.message || err);
          writeRegistry(userDataPath, existingReg);
          return { ok: false, item: publicItem(existing), error: existing.lastError };
        }
      } else if (enable) {
        try {
          const loaded = await loadOne(ses, existing);
          if (loaded?.id) {
            existing.chromeId = loaded.id;
            writeRegistry(userDataPath, existingReg);
          }
        } catch (_) {
          /* already loaded */
        }
      }
      return { ok: true, item: publicItem(existing), alreadyInstalled: true };
    }
    if (existing) {
      existingReg.items = existingReg.items.filter((x) => x.id !== existing.id);
      writeRegistry(userDataPath, existingReg);
    }
  }

  let staging = null;
  let manifestDir = sourcePath;

  const stat = fs.statSync(sourcePath);
  if (stat.isFile() && /\.(zip|crx)$/i.test(sourcePath)) {
    staging = path.join(extensionsRoot(userDataPath), `_staging_${randomUUID()}`);
    let archivePath = sourcePath;
    let extractedCrxZip = null;
    if (/\.crx$/i.test(sourcePath)) {
      extractedCrxZip = path.join(extensionsRoot(userDataPath), `_crx_${randomUUID()}.zip`);
      fs.mkdirSync(extensionsRoot(userDataPath), { recursive: true });
      extractCrxPayload(sourcePath, extractedCrxZip);
      archivePath = extractedCrxZip;
    }
    try {
      await unzipTo(archivePath, staging);
    } finally {
      if (extractedCrxZip) fs.rmSync(extractedCrxZip, { force: true });
    }
    manifestDir = findManifestDir(staging);
  } else if (stat.isDirectory()) {
    manifestDir = sourcePath;
  } else {
    throw new Error('Нужна папка с распакованным расширением, .zip или .crx');
  }

  validateExtensionTree(manifestDir);
  const manifest = readManifest(manifestDir);
  const perms = analyzePermissions(collectPermissions(manifest));
  const id = randomUUID();
  const dest = path.join(extensionsRoot(userDataPath), id);
  if (fs.existsSync(dest)) rmrf(dest);
  copyDir(manifestDir, dest);
  if (/claude/i.test(String(manifest.name || '')) || normalizedStoreId === 'fcoeoabgfenejglbffodgkkbkcdhcgfn') {
    try {
      patchClaudeExtensionDir(dest);
    } catch (_) {
      /* ignore */
    }
  }
  if (staging) rmrf(staging);

  const displayName = String(manifest.name).replace(/^__MSG_|__$/g, '') || 'Extension';
  const item = {
    id,
    name: displayName,
    version: String(manifest.version || '0'),
    description: String(manifest.description || ''),
    manifestVersion: Number(manifest.manifest_version) || 2,
    permissions: perms.permissions,
    dangerous: perms.dangerous,
    risk: perms.risk,
    enabled: !!enable,
    path: dest,
    installedAt: new Date().toISOString(),
    storeId: normalizedStoreId || undefined,
    // CWS + VPN stay on the toolbar so the icon appears after install.
    pinnedToolbar: !!normalizedStoreId || /browsec|vpn/i.test(displayName),
  };

  // Prefer readable name from _locales if MSG placeholder
  if (/^__MSG_/.test(String(manifest.name || ''))) {
    try {
      const locale =
        manifest.default_locale ||
        (fs.existsSync(path.join(dest, '_locales', 'en'))
          ? 'en'
          : fs.existsSync(path.join(dest, '_locales', 'ru'))
            ? 'ru'
            : null);
      if (locale) {
        const messages = JSON.parse(
          fs.readFileSync(path.join(dest, '_locales', locale, 'messages.json'), 'utf8')
        );
        const key = String(manifest.name).replace(/^__MSG_/, '').replace(/__$/, '');
        if (messages[key]?.message) item.name = messages[key].message;
      }
    } catch (_) {
      /* keep */
    }
  }

  const reg = readRegistry(userDataPath);
  if (normalizedStoreId) {
    reg.items = reg.items.filter((x) => String(x.storeId || '').toLowerCase() !== normalizedStoreId);
  }
  reg.items.unshift(item);
  writeRegistry(userDataPath, reg);

  let loadError = null;
  if (item.enabled) {
    try {
      const loaded = await loadOne(ses, item);
      item.chromeId = loaded?.id;
      writeRegistry(userDataPath, reg);
    } catch (err) {
      loadError = String(err.message || err);
      // Keep installed but mark disabled if load fails hard
      item.enabled = false;
      item.lastError = loadError;
      writeRegistry(userDataPath, reg);
    }
  }

  return {
    ok: !loadError,
    item: publicItem(item),
    warning:
      perms.risk === 'high'
        ? 'Расширение запрашивает опасные права (доступ ко всем сайтам / сеть / отладчик). Устанавливайте только из доверенных источников.'
        : perms.dangerous.length
          ? 'Расширение запрашивает чувствительные разрешения.'
          : null,
    error: loadError,
  };
}

async function setEnabled(userDataPath, ses, id, enabled) {
  const reg = readRegistry(userDataPath);
  const item = reg.items.find((x) => x.id === id);
  if (!item) throw new Error('Расширение не найдено');
  item.enabled = !!enabled;
  writeRegistry(userDataPath, reg);

  const chromeId = item.chromeId;
  if (!enabled && chromeId) {
    await unloadOne(ses, chromeId);
  } else if (!enabled) {
    // try unload by scanning
    const api = ses.extensions || ses;
    for (const ext of api.getAllExtensions?.() || []) {
      if (ext.path === item.path) await unloadOne(ses, ext.id);
    }
  } else {
    const loaded = await loadOne(ses, item);
    item.chromeId = loaded?.id;
    writeRegistry(userDataPath, reg);
  }
  return listExtensions(userDataPath, ses);
}

async function removeExtension(userDataPath, ses, id) {
  const reg = readRegistry(userDataPath);
  const item = reg.items.find((x) => x.id === id);
  if (!item) return listExtensions(userDataPath, ses);
  if (item.chromeId) await unloadOne(ses, item.chromeId);
  else {
    const api = ses.extensions || ses;
    for (const ext of api.getAllExtensions?.() || []) {
      if (ext.path === item.path) await unloadOne(ses, ext.id);
    }
  }
  try {
    const root = path.resolve(extensionsRoot(userDataPath));
    const target = path.resolve(item.path || '');
    const rel = path.relative(root, target);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) rmrf(target);
  } catch (_) {
    /* ignore */
  }
  reg.items = reg.items.filter((x) => x.id !== id);
  writeRegistry(userDataPath, reg);
  return listExtensions(userDataPath, ses);
}

function previewPath(sourcePath) {
  let dir = sourcePath;
  if (fs.statSync(sourcePath).isFile()) {
    throw new Error('Для предпросмотра укажите распакованную папку (не zip)');
  }
  const manifest = readManifest(dir);
  const perms = analyzePermissions(collectPermissions(manifest));
  return {
    name: manifest.name,
    version: manifest.version,
    description: manifest.description || '',
    manifestVersion: manifest.manifest_version,
    ...perms,
  };
}

module.exports = {
  listExtensions,
  listRegistryItems,
  setPinnedToolbar,
  reloadAll,
  loadOne,
  unloadOne,
  installFromPath,
  setEnabled,
  removeExtension,
  previewPath,
  analyzePermissions,
  patchClaudeExtensionDir,
  CLAUDE_CF_SCRIPT_EXCLUDES,
};
