'use strict';

const fs = require('fs');
const path = require('path');

const FILE = 'session-tabs.json';
const MAX_TABS = 24;

function filePath(userDataPath) {
  return path.join(userDataPath, FILE);
}

function loadSession(userDataPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(userDataPath), 'utf8'));
    const tabs = Array.isArray(raw.tabs) ? raw.tabs : [];
    return {
      tabs: tabs.slice(0, MAX_TABS),
      activeUrl: String(raw.activeUrl || ''),
      activeIsHome: !!raw.activeIsHome,
    };
  } catch (_) {
    return { tabs: [], activeUrl: '', activeIsHome: true };
  }
}

function serializeTab(tab) {
  if (!tab || tab.isIncognito || tab.isPopup) return null;
  if (tab.isHome || tab.isSystemAgent) {
    return {
      kind: 'home',
      title: 'Schai',
      url: 'schai://agent',
      collapsed: !!tab.collapsed,
    };
  }
  if (tab.isMessages) {
    return { kind: 'messages', title: 'Чаты', url: tab.url || '' };
  }
  if (tab.isNtp) {
    return { kind: 'ntp', title: 'Schai GPT', url: 'schai://newtab' };
  }
  const url = String(tab.url || '');
  if (!/^https?:\/\//i.test(url)) return null;
  if (/claude\.ai\/oauth|chromiumapp\.org|\/oauth\/authorize|accounts\.google\.com\/o\/oauth/i.test(url)) {
    return null;
  }
  return {
    kind: tab.isMask ? 'mask' : 'web',
    title: String(tab.customTitle || tab.title || url).slice(0, 120),
    customTitle: String(tab.customTitle || '').slice(0, 80),
    url: url.slice(0, 2048),
  };
}

function saveSession(userDataPath, tabs, activeTab) {
  const items = [];
  for (const tab of tabs) {
    const row = serializeTab(tab);
    if (row) items.push(row);
    if (items.length >= MAX_TABS) break;
  }
  if (!items.some((t) => t.kind === 'home')) {
    items.unshift({ kind: 'home', title: 'Schai', url: 'schai://agent', collapsed: false });
  }
  const payload = {
    tabs: items,
    activeUrl: /claude\.ai\/oauth|chromiumapp\.org|\/oauth\/authorize/i.test(String(activeTab?.url || ''))
      ? 'schai://agent'
      : String(activeTab?.url || ''),
    activeIsHome:
      !!(activeTab?.isHome || activeTab?.isSystemAgent) ||
      /claude\.ai\/oauth|chromiumapp\.org|\/oauth\/authorize/i.test(String(activeTab?.url || '')),
    savedAt: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(filePath(userDataPath), JSON.stringify(payload, null, 2), 'utf8');
  } catch (_) {
    /* ignore disk errors */
  }
}

module.exports = { loadSession, saveSession };
