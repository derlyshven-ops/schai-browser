'use strict';

/**
 * Toolbar helpers for Chrome extensions (icons + popup URL).
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { isSidePanelExtension, resolvePanelPath } = require('./extension-sidepanel');

function pickIconRel(manifest) {
  const sources = [
    manifest?.action?.default_icon,
    manifest?.browser_action?.default_icon,
    manifest?.icons,
  ];
  for (const icons of sources) {
    if (!icons) continue;
    if (typeof icons === 'string') return icons;
    if (typeof icons === 'object') {
      const keys = Object.keys(icons)
        .map(Number)
        .filter((n) => Number.isFinite(n))
        .sort((a, b) => a - b);
      for (const size of [16, 19, 24, 32, 48, 128]) {
        if (icons[String(size)]) return icons[String(size)];
      }
      for (const k of keys) {
        if (icons[String(k)]) return icons[String(k)];
      }
      const any = Object.values(icons).find((v) => typeof v === 'string');
      if (any) return any;
    }
  }
  return '';
}

function iconDataUrl(extPath, manifest) {
  const rel = pickIconRel(manifest);
  if (!rel) return '';
  const full = path.normalize(path.join(extPath, rel));
  if (!full.startsWith(path.normalize(extPath))) return '';
  if (!fs.existsSync(full)) return '';
  try {
    const buf = fs.readFileSync(full);
    const ext = path.extname(full).toLowerCase();
    const mime =
      ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.webp'
            ? 'image/webp'
            : 'image/png';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

function popupPath(manifest, extPath) {
  return (
    manifest?.action?.default_popup ||
    manifest?.browser_action?.default_popup ||
    resolvePanelPath(manifest, extPath, '') ||
    ''
  );
}

function optionsPath(manifest) {
  if (typeof manifest?.options_ui?.page === 'string') return manifest.options_ui.page;
  if (typeof manifest?.options_page === 'string') return manifest.options_page;
  return '';
}

/**
 * Build toolbar entries from registry + loaded Electron extensions.
 */
function listToolbarExtensions(registryItems, ses) {
  const api = ses?.extensions || ses;
  const loaded = api?.getAllExtensions?.() || [];
  const byPath = new Map(loaded.map((e) => [path.normalize(e.path), e]));
  const byId = new Map(loaded.map((e) => [e.id, e]));

  const out = [];
  for (const item of registryItems || []) {
    if (!item.enabled) continue;
    const loadedExt =
      (item.chromeId && byId.get(item.chromeId)) ||
      byPath.get(path.normalize(item.path || '')) ||
      null;
    if (!loadedExt) continue;
    let manifest = loadedExt.manifest || {};
    try {
      if (!manifest.name && item.path) {
        manifest = JSON.parse(fs.readFileSync(path.join(item.path, 'manifest.json'), 'utf8'));
      }
    } catch (_) {
      /* keep */
    }
    const popup = popupPath(manifest, loadedExt.path);
    const options = optionsPath(manifest);
    const isVpn = /browsec|vpn/i.test(String(item.name || manifest.name || ''));
    const hasSidePanel = isSidePanelExtension(manifest, loadedExt.path);
    out.push({
      id: item.id,
      chromeId: loadedExt.id,
      name: item.name || loadedExt.name || 'Расширение',
      icon: iconDataUrl(loadedExt.path, manifest) || '',
      hasPopup: !!popup || hasSidePanel,
      popup,
      hasSidePanel,
      hasOptions: !!options,
      options,
      pinned: item.pinnedToolbar !== false && (item.pinnedToolbar === true || isVpn),
      isVpn,
      url: loadedExt.url,
    });
  }
  // VPN first, then pinned, then rest
  out.sort((a, b) => {
    if (a.isVpn !== b.isVpn) return a.isVpn ? -1 : 1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return String(a.name).localeCompare(String(b.name), 'ru');
  });
  return out;
}

function extensionPageUrl(loadedExt, relPath) {
  if (!loadedExt?.url || !relPath) return '';
  const base = loadedExt.url.endsWith('/') ? loadedExt.url : `${loadedExt.url}/`;
  return new URL(String(relPath).replace(/^\//, ''), base).href;
}

function fileIconFallback() {
  return pathToFileURL(path.join(__dirname, 'assets/menu/extensions.png')).href;
}

module.exports = {
  listToolbarExtensions,
  extensionPageUrl,
  iconDataUrl,
  popupPath,
  fileIconFallback,
};
