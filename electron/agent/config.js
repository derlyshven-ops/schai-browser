'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULTS = {
  // Site APIs are fixed; kept for backward compat / override in rare cases
  apiUrl: process.env.SCHAI_API_URL || 'https://schai.ru/api/persona',
  apiKey: process.env.SCHAI_API_KEY || '',
  model: process.env.SCHAI_MODEL || 'schai-gpt',
  // Подтверждение действий агента: 'manual' — спрашивать каждое, 'auto' — только опасные.
  agentApproval: 'manual',
  // Песочница macOS для команд без подтверждения (из Codex): 'on' — запись только в проект, 'off' — выключена.
  agentSandbox: 'on',
  authEmail: '',
  workspace: path.join(os.homedir(), 'Desktop'),
  updateFeedUrl: process.env.SCHAI_UPDATE_URL || 'https://browser.schai.ru/desktop/',
  stream: true,
  showBookmarksBar: true,
  /** First-run import dialog already shown/dismissed */
  importOnboardingSeen: false,
  /** full = fixed-width tabs + scroll; compact = shrink all tabs so they stay visible */
  tabsLayout: 'compact',
  devtoolsHeight: 360,
  autoUpdate: true,
  osNotifyPrimed: false,
  updateSnoozeUntil: '',
  updateSnoozedVersion: '',
  /** Attach page screenshot/text to agent requests when a tab is open */
  attachPageVision: true,
  /**
   * Manual override for page control. Default path: open AI panel → drive
   * the active tab. Only an explicit user off (agentPageControlUserSet)
   * blocks clicks/typing.
   */
  agentPageControl: true,
  agentPageControlUserSet: false,
  /**
   * Site Persona GPT capabilities (schai.ru parity).
   * Chat is knowledge-first: the selected model answers without tools.
   * webSearch=true ≈ site «поиск в интернете» toggle ON (used only when the
   * question needs fresh facts, not on every message).
   * useSiteOrchestrator: n8n runs only for marketplace / Metrika / Docs.
   */
  webSearch: true,
  skillId: null,
  useSiteSkills: true,
  useSiteOrchestrator: true,
  /** Address-bar search only: schai | google | yandex */
  searchEngine: 'yandex',
  /** 1 = default search migrated from implicit Schai → Yandex */
  searchDefaultsRev: 1,
  profileAvatar: '',
  profileUrl: 'https://schai.ru/profile',
  profileName: '',
  /** Cached schai.ru username for /api/profile/bundle lookups. */
  profileUsername: '',
  /** Auth user id that profileAvatar belongs to (migrate scrape poison). */
  profileUserId: '',
  /** Password manager: only HTTPS origins */
  passwordsHttpsOnly: true,
  /** Safe Browsing local heuristics always on; Google API if key set */
  safeBrowsing: true,
  safeBrowsingApiKey: process.env.SCHAI_SAFE_BROWSING_KEY || '',
  /** Block navigation when Safe Browsing marks URL dangerous */
  safeBrowsingBlock: true,
  /**
   * Built-in EasyList engine stays attached for HTTPS-First rewrites only.
   * Filtering is gone: it broke pages and the blank-page dialog kept popping up.
   */
  adblock: false,
  /** Legacy: shield / settings used to write this. Ignored from rev 2. */
  adblockUserSet: false,
  /** 2 = blocker removed; force off even if the user had turned the shield on */
  adblockDefaultsRev: 2,
  /** Site hosts where the blocker used to be off (kept for checkout exceptions) */
  adblockExceptions: [],
  /** Try https:// first when the user follows http:// */
  httpsFirst: true,
  /** Hosts (eTLD+1) where HTTPS-First is off — checkout POST must stay POST */
  httpsFirstExceptions: [],
  /** Origins / eTLD+1 that should never show the page-translate bar */
  neverTranslateOrigins: [],
  /** One-shot: drop a mistaken «Никогда» for schai.store password save */
  clearedSchaiStoreNeverSaveRev: 0,
  /** Browser chrome / NTP theme. Page content is never inverted. */
  chromeTheme: 'dark',
  /** One-shot: legacy Browsec seed / disable (Chrome VPN APIs missing in Electron) */
  bundledVpnSeeded: false,
  /** Browser-wide proxy (Schai VPN panel) */
  browserVpn: {
    enabled: false,
    type: 'socks5',
    host: '',
    port: '',
    username: '',
    password: '',
    bypass: '<local>;*.schai.ru;schai.ru',
  },
  /** Schai Agent IDE chrome layout */
  ideLayout: {
    rail: true,
    explorer: true,
    panels: false,
    chat: true,
    editor: false,
    panelTab: 'terminal',
    panelHeight: 32,
    explorerWidth: 280,
    editorHeight: 42,
    railWidth: 248,
  },
  /** Defaults for Mask (antidetect) tabs — modular toggles */
  mask: {
    chromeEmulation: true,
    fingerprint: {
      enabled: true,
      seed: '',
    },
    proxy: {
      enabled: false,
      type: 'http',
      host: '',
      port: '',
      username: '',
      password: '',
      bypass: '<local>',
    },
    customUserAgent: '',
    autoOpen: true,
    autoDetect: true,
    autoDomains: ['proxy.house'],
    /** Persist Mask browsing history into shared history.json */
    saveHistory: false,
  },
};

function configPath(userDataPath) {
  return path.join(userDataPath, 'schai-config.json');
}

function mergeMask(raw) {
  const base = DEFAULTS.mask || {};
  const incoming = raw && typeof raw === 'object' ? raw : {};
  const next = {
    ...base,
    ...incoming,
    fingerprint: {
      ...(base.fingerprint || {}),
      ...(incoming.fingerprint && typeof incoming.fingerprint === 'object'
        ? incoming.fingerprint
        : {}),
    },
    proxy: {
      ...(base.proxy || {}),
      ...(incoming.proxy && typeof incoming.proxy === 'object' ? incoming.proxy : {}),
    },
  };
  if (Object.prototype.hasOwnProperty.call(incoming, 'autoDomains')) {
    next.autoDomains = incoming.autoDomains;
  }
  return next;
}

function persistConfigDisk(userDataPath, loaded) {
  try {
    const disk = { ...loaded };
    delete disk.apiKey;
    delete disk.safeBrowsingApiKey;
    fs.writeFileSync(configPath(userDataPath), JSON.stringify(disk, null, 2), 'utf8');
  } catch (_) {
    /* keep in-memory default */
  }
}

function loadConfig(userDataPath) {
  try {
    if (fs.existsSync(configPath(userDataPath))) {
      const raw = JSON.parse(fs.readFileSync(configPath(userDataPath), 'utf8'));
      const loaded = { ...DEFAULTS, ...raw };
      loaded.mask = mergeMask(loaded.mask);
      let persist = false;
      // Only retire built-in chat IDs. Never change a custom provider's model.
      if (['gpt-5.4', 'gpt-5.5', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol',
           'claude-opus-5', 'claude-fable-5', 'grok-4.5', 'gemini-3.1-pro',
           'kimi-k2.7-code', 'kimi-k3'].includes(loaded.model)) {
        loaded.model = 'schai-gpt';
        persist = true;
      }
      if (Number(loaded.searchDefaultsRev || 0) < 1) {
        if (!loaded.searchEngine || loaded.searchEngine === 'schai') {
          loaded.searchEngine = 'yandex';
        }
        loaded.searchDefaultsRev = 1;
        persist = true;
      }
      // Rev 2: remove the built-in blocker for everyone, including an explicit ON.
      if (Number(raw.adblockDefaultsRev || 0) < 2 || loaded.adblock === true) {
        loaded.adblock = false;
        loaded.adblockDefaultsRev = 2;
        persist = true;
      }
      if (persist) persistConfigDisk(userDataPath, loaded);
      return loaded;
    }
  } catch (_) {
    /* defaults */
  }
  return { ...DEFAULTS, mask: mergeMask(DEFAULTS.mask) };
}

function saveConfig(userDataPath, patch) {
  const current = loadConfig(userDataPath);
  const next = { ...current, ...patch };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'mask')) {
    next.mask = mergeMask({ ...current.mask, ...patch.mask });
  }
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'ideLayout')) {
    next.ideLayout = {
      ...(DEFAULTS.ideLayout || {}),
      ...(current.ideLayout || {}),
      ...(patch.ideLayout || {}),
    };
  }
  const disk = { ...next };
  // Secrets belong in secret-store (or process env), never JSON.
  delete disk.apiKey;
  delete disk.safeBrowsingApiKey;
  fs.writeFileSync(configPath(userDataPath), JSON.stringify(disk, null, 2), 'utf8');
  return next;
}

module.exports = { loadConfig, saveConfig, DEFAULTS };
