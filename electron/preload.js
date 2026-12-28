'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Platform marker for the shell UI: macOS uses the native traffic lights and
// hides the custom minimise/maximise/close buttons, so the tab row needs a
// gutter on the left instead.
const applyPlatformClass = () => {
  if (!document.body) return;
  document.body.classList.add(`is-${process.platform}`);
  if (process.platform === 'darwin') document.body.classList.add('is-mac');
};
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', applyPlatformClass, { once: true });
} else {
  applyPlatformClass();
}

contextBridge.exposeInMainWorld('schaiPlatform', {
  os: process.platform,
  isMac: process.platform === 'darwin',
});

contextBridge.exposeInMainWorld('schai', {
  claimWelcome: () => ipcRenderer.invoke('schai:claim-welcome'),
  getState: () => ipcRenderer.invoke('schai:get-state'),
  createTab: (url) => ipcRenderer.invoke('schai:create-tab', url),
  newAgentTab: () => ipcRenderer.invoke('schai:new-agent-tab'),
  openAgentSettings: (pane) => ipcRenderer.invoke('schai:open-system-agent', '', pane),
  openSystemAgent: (query) => ipcRenderer.invoke('schai:open-system-agent', query || ''),
  openMessages: () => ipcRenderer.invoke('schai:open-messages'),
  toggleMessages: () => ipcRenderer.invoke('schai:toggle-messages'),
  newIncognitoTab: () => ipcRenderer.invoke('schai:new-incognito-tab'),
  newMaskTab: (url) => ipcRenderer.invoke('schai:new-mask-tab', url || ''),
  newTabContextMenu: () => ipcRenderer.invoke('schai:new-tab-context-menu'),
  browserMenu: (opts) => ipcRenderer.invoke('schai:browser-menu', opts || null),
  onOpenBrowserPanel: (cb) => {
    const listener = (_e, kind) => cb(kind);
    ipcRenderer.on('schai:open-browser-panel', listener);
    return () => ipcRenderer.removeListener('schai:open-browser-panel', listener);
  },
  onMenuClearData: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:menu-clear-data', listener);
    return () => ipcRenderer.removeListener('schai:menu-clear-data', listener);
  },
  onMenuCheckUpdate: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:menu-check-update', listener);
    return () => ipcRenderer.removeListener('schai:menu-check-update', listener);
  },
  getMaskConfig: () => ipcRenderer.invoke('schai:mask-config'),
  setMaskConfig: (patch) => ipcRenderer.invoke('schai:mask-config-set', patch || {}),
  newMaskSeed: () => ipcRenderer.invoke('schai:mask-new-seed'),
  closeTab: (id) => ipcRenderer.invoke('schai:close-tab', id),
  switchTab: (id) => ipcRenderer.invoke('schai:switch-tab', id),
  toggleTabCollapsed: (id) => ipcRenderer.invoke('schai:toggle-tab-collapsed', id),
  tabContextMenu: (id) => ipcRenderer.invoke('schai:tab-context-menu', id),
  renameTab: (id, title) => ipcRenderer.invoke('schai:rename-tab', { id, title }),
  reorderTabs: (fromId, toId, place) =>
    ipcRenderer.invoke('schai:reorder-tabs', { fromId, toId, place }),
  extensionOpen: (payload) => ipcRenderer.invoke('schai:extension-open', payload || {}),
  windowAction: (action) => ipcRenderer.invoke('schai:window', action),
  zoom: (action) => ipcRenderer.invoke('schai:zoom', action),
  goBack: () => ipcRenderer.invoke('schai:nav', 'back'),
  goForward: () => ipcRenderer.invoke('schai:nav', 'forward'),
  reload: () => ipcRenderer.invoke('schai:nav', 'reload'),
  navigate: (url) => ipcRenderer.invoke('schai:navigate', url),
  toggleAgent: () => ipcRenderer.invoke('schai:toggle-agent'),
  setAgentOpen: (open) => ipcRenderer.invoke('schai:set-agent-open', open),
  setAgentWidth: (width) => ipcRenderer.invoke('schai:set-agent-width', width),
  setPanelWidth: (width) => ipcRenderer.invoke('schai:set-panel-width', width),
  sendChat: (text) => ipcRenderer.invoke('schai:chat', text),
  retryAgentPanel: () => ipcRenderer.invoke('schai:agent-panel-retry'),
  onRestoreSidebarDraft: (callback) => {
    const listener = (_event, text) => callback(text);
    ipcRenderer.on('schai:restore-sidebar-draft', listener);
    return () => ipcRenderer.removeListener('schai:restore-sidebar-draft', listener);
  },
  cancelChat: () => ipcRenderer.invoke('schai:chat-cancel'),
  getConfig: () => ipcRenderer.invoke('schai:get-config'),
  saveConfig: (patch) => ipcRenderer.invoke('schai:save-config', patch),
  pickWorkspace: () => ipcRenderer.invoke('schai:pick-workspace'),
  login: (email, password) => ipcRenderer.invoke('schai:login', { email, password }),
  logout: () => ipcRenderer.invoke('schai:logout'),
  syncAuth: () => ipcRenderer.invoke('schai:sync-auth'),
  usage: () => ipcRenderer.invoke('schai:usage'),
  models: () => ipcRenderer.invoke('schai:models'),
  openProfile: () => ipcRenderer.invoke('schai:open-profile'),
  sshList: () => ipcRenderer.invoke('schai:ssh-list'),
  sshUpsert: (host) => ipcRenderer.invoke('schai:ssh-upsert', host),
  sshRemove: (id) => ipcRenderer.invoke('schai:ssh-remove', id),
  auditTail: () => ipcRenderer.invoke('schai:audit-tail'),
  bookmarksList: () => ipcRenderer.invoke('schai:bookmarks-list'),
  bookmarksAdd: (row) => ipcRenderer.invoke('schai:bookmarks-add', row || null),
  bookmarksRemove: (id) => ipcRenderer.invoke('schai:bookmarks-remove', id),
  bookmarksRename: (id, title) =>
    ipcRenderer.invoke('schai:bookmarks-rename', { id, title }),
  bookmarksReorder: (fromId, toId) =>
    ipcRenderer.invoke('schai:bookmarks-reorder', { fromId, toId }),
  bookmarkContextMenu: (bookmark) =>
    ipcRenderer.invoke('schai:bookmark-context-menu', bookmark || {}),
  onTextPrompt: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:text-prompt', listener);
    return () => ipcRenderer.removeListener('schai:text-prompt', listener);
  },
  setBookmarksBar: (show) => ipcRenderer.invoke('schai:set-bookmarks-bar', show),
  openBookmarksModal: () => ipcRenderer.invoke('schai:open-bookmarks-modal'),
  onOpenBookmarksModal: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:open-bookmarks-modal', listener);
    return () => ipcRenderer.removeListener('schai:open-bookmarks-modal', listener);
  },
  findInPage: (opts) => ipcRenderer.invoke('schai:find-in-page', opts || {}),
  stopFindInPage: () => ipcRenderer.invoke('schai:stop-find-in-page'),
  setFindBarOpen: (open) => ipcRenderer.invoke('schai:set-find-bar-open', !!open),
  onFoundInPage: (cb) => {
    const listener = (_e, result) => cb(result);
    ipcRenderer.on('schai:found-in-page', listener);
    return () => ipcRenderer.removeListener('schai:found-in-page', listener);
  },
  onFindShortcut: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:find-shortcut', listener);
    return () => ipcRenderer.removeListener('schai:find-shortcut', listener);
  },
  onFindFocusInput: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:find-focus-input', listener);
    return () => ipcRenderer.removeListener('schai:find-focus-input', listener);
  },
  onFindType: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:find-type', listener);
    return () => ipcRenderer.removeListener('schai:find-type', listener);
  },
  setChromeHeight: (height) => ipcRenderer.invoke('schai:set-chrome-height', height),
  setDevtoolsHeight: (height) => ipcRenderer.invoke('schai:set-devtools-height', height),
  setUiOverlay: (mode, extra) => ipcRenderer.invoke('schai:set-ui-overlay', mode, extra || null),
  showSuggestOverlay: (payload) => ipcRenderer.invoke('schai:suggest-overlay-show', payload || null),
  hideSuggestOverlay: () => ipcRenderer.invoke('schai:suggest-overlay-hide'),
  highlightSuggestOverlay: (index) =>
    ipcRenderer.invoke('schai:suggest-overlay-highlight', index),
  suggestKeepAlive: () => ipcRenderer.invoke('schai:suggest-keep-alive'),
  onSuggestPicked: (cb) => {
    const listener = (_e, target) => cb(target);
    ipcRenderer.on('schai:suggest-picked', listener);
    return () => ipcRenderer.removeListener('schai:suggest-picked', listener);
  },
  onSuggestPointer: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:suggest-pointer', listener);
    return () => ipcRenderer.removeListener('schai:suggest-pointer', listener);
  },
  onSuggestClosed: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:suggest-closed', listener);
    return () => ipcRenderer.removeListener('schai:suggest-closed', listener);
  },
  historyList: () => ipcRenderer.invoke('schai:history-list'),
  historyClear: () => ipcRenderer.invoke('schai:history-clear'),
  importDetect: () => ipcRenderer.invoke('schai:import-detect'),
  importOnboardingSeen: () => ipcRenderer.invoke('schai:import-onboarding-seen'),
  importFromBrowser: (opts) => ipcRenderer.invoke('schai:import-from-browser', opts || {}),
  importPasswordsCsv: () => ipcRenderer.invoke('schai:import-passwords-csv'),
  extensionsList: () => ipcRenderer.invoke('schai:extensions-list'),
  extensionsInstallDir: () => ipcRenderer.invoke('schai:extensions-install-dir'),
  extensionsInstallZip: () => ipcRenderer.invoke('schai:extensions-install-zip'),
  extensionsInstallLink: (value) => ipcRenderer.invoke('schai:extensions-install-link', value),
  extensionsSetEnabled: (id, enabled) =>
    ipcRenderer.invoke('schai:extensions-set-enabled', { id, enabled }),
  extensionsRemove: (id) => ipcRenderer.invoke('schai:extensions-remove', id),
  notificationsList: () => ipcRenderer.invoke('schai:notifications-list'),
  notificationsSetDefault: (allow) => ipcRenderer.invoke('schai:notifications-set-default', allow),
  notificationsSet: (origin, permission) =>
    ipcRenderer.invoke('schai:notifications-set', { origin, permission }),
  notificationsRemove: (origin) => ipcRenderer.invoke('schai:notifications-remove', origin),
  notificationsTest: () => ipcRenderer.invoke('schai:notifications-test'),
  passwordsList: () => ipcRenderer.invoke('schai:passwords-list'),
  passwordsSearch: (query) => ipcRenderer.invoke('schai:passwords-search', query),
  passwordsUpsert: (row) => ipcRenderer.invoke('schai:passwords-upsert', row),
  passwordsRemove: (id) => ipcRenderer.invoke('schai:passwords-remove', id),
  clipboardWrite: (text) => ipcRenderer.invoke('schai:clipboard-write', text),
  passwordSaveDecision: (payload) => ipcRenderer.invoke('schai:pw-save-decision', payload),
  passwordAutofillDecision: (payload) =>
    ipcRenderer.invoke('schai:pw-autofill-decision', payload || {}),
  vaultStatus: () => ipcRenderer.invoke('schai:vault-status'),
  vaultUnlock: (password) => ipcRenderer.invoke('schai:vault-unlock', password),
  vaultLock: () => ipcRenderer.invoke('schai:vault-lock'),
  vaultSetMaster: (payload) => ipcRenderer.invoke('schai:vault-set-master', payload),
  vaultChangeMaster: (payload) => ipcRenderer.invoke('schai:vault-change-master', payload),
  vaultRemoveMaster: (password) => ipcRenderer.invoke('schai:vault-remove-master', password),
  vaultSetLockMinutes: (minutes) => ipcRenderer.invoke('schai:vault-set-lock-minutes', minutes),
  onPasswordSaveOffer: (cb) => {
    const listener = (_e, offer) => cb(offer);
    ipcRenderer.on('schai:password-save-offer', listener);
    return () => ipcRenderer.removeListener('schai:password-save-offer', listener);
  },
  onPasswordAutofillOffer: (cb) => {
    const listener = (_e, offer) => cb(offer);
    ipcRenderer.on('schai:password-autofill-offer', listener);
    return () => ipcRenderer.removeListener('schai:password-autofill-offer', listener);
  },
  onVaultStatus: (cb) => {
    const listener = (_e, st) => cb(st);
    ipcRenderer.on('schai:vault-status', listener);
    return () => ipcRenderer.removeListener('schai:vault-status', listener);
  },
  onVaultLocked: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:vault-locked', listener);
    return () => ipcRenderer.removeListener('schai:vault-locked', listener);
  },
  onMaskSuggestion: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:mask-suggestion', listener);
    return () => ipcRenderer.removeListener('schai:mask-suggestion', listener);
  },
  downloadsList: () => ipcRenderer.invoke('schai:downloads-list'),
  downloadsShelf: () => ipcRenderer.invoke('schai:downloads-shelf'),
  collapseDownloadShelf: (collapsed) => ipcRenderer.invoke('schai:download-shelf-collapse', collapsed),
  downloadShelfAction: (payload) => ipcRenderer.invoke('schai:download-shelf-action', payload || {}),
  searchSuggest: (query) => ipcRenderer.invoke('schai:search-suggest', query),
  pageAskAgent: () => ipcRenderer.invoke('schai:page-ask-agent'),
  pageTranslate: () => ipcRenderer.invoke('schai:page-translate'),
  dismissPageTranslate: (payload) => ipcRenderer.invoke('schai:page-translate-dismiss', payload || {}),
  translateSelection: (text) => ipcRenderer.invoke('schai:translate-selection', { text }),
  setAdblock: (enabled) => ipcRenderer.invoke('schai:set-adblock', enabled),
  setAgentPageControl: (enabled) => ipcRenderer.invoke('schai:set-agent-page-control', enabled),
  blankPageDecision: (payload) => ipcRenderer.invoke('schai:blank-page-decision', payload || {}),
  onBlankPage: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:blank-page', listener);
    return () => ipcRenderer.removeListener('schai:blank-page', listener);
  },
  checkoutExceptionDecision: (payload) =>
    ipcRenderer.invoke('schai:checkout-exception-decision', payload || {}),
  onCheckoutException: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:checkout-exception', listener);
    return () => ipcRenderer.removeListener('schai:checkout-exception', listener);
  },
  externalProtocolDecision: (payload) =>
    ipcRenderer.invoke('schai:external-protocol-decision', payload || {}),
  onExternalProtocol: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:external-protocol', listener);
    return () => ipcRenderer.removeListener('schai:external-protocol', listener);
  },
  onCheckoutHint: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:checkout-hint', listener);
    return () => ipcRenderer.removeListener('schai:checkout-hint', listener);
  },
  onOffline: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:offline', listener);
    return () => ipcRenderer.removeListener('schai:offline', listener);
  },
  onNavFail: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:nav-fail', listener);
    return () => ipcRenderer.removeListener('schai:nav-fail', listener);
  },
  showDownloadLocation: (id) => ipcRenderer.invoke('schai:download-show-location', id),
  onDownloadsShelf: (cb) => {
    const listener = (_e, items, collapsed) => cb(items, collapsed);
    ipcRenderer.on('schai:downloads-shelf', listener);
    return () => ipcRenderer.removeListener('schai:downloads-shelf', listener);
  },
  onDownloadDanger: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:download-danger', listener);
    return () => ipcRenderer.removeListener('schai:download-danger', listener);
  },
  clearBrowsingData: () => ipcRenderer.invoke('schai:clear-browsing-data'),
  defaultBrowserStatus: () => ipcRenderer.invoke('schai:default-browser-status'),
  setDefaultBrowser: () => ipcRenderer.invoke('schai:set-default-browser'),
  versionInfo: () => ipcRenderer.invoke('schai:version-info'),
  updateStatus: () => ipcRenderer.invoke('schai:update-status'),
  checkUpdates: (opts) => ipcRenderer.invoke('schai:check-updates', opts || { force: true }),
  installUpdate: () => ipcRenderer.invoke('schai:install-update'),
  snoozeUpdate: (version) => ipcRenderer.invoke('schai:update-snooze', version),
  setUpdateFeed: (url) => ipcRenderer.invoke('schai:set-update-feed', url),
  onUpdateStatus: (cb) => {
    const listener = (_e, status) => cb(status);
    ipcRenderer.on('schai:update-status', listener);
    return () => ipcRenderer.removeListener('schai:update-status', listener);
  },
  onState: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on('schai:state', listener);
    return () => ipcRenderer.removeListener('schai:state', listener);
  },
  onTabLoading: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:tab-loading', listener);
    return () => ipcRenderer.removeListener('schai:tab-loading', listener);
  },
  onChatEvent: (cb) => {
    const listener = (_e, event) => cb(event);
    ipcRenderer.on('schai:chat-event', listener);
    return () => ipcRenderer.removeListener('schai:chat-event', listener);
  },
  onUsage: (cb) => {
    const listener = (_e, usage) => cb(usage);
    ipcRenderer.on('schai:usage', listener);
    return () => ipcRenderer.removeListener('schai:usage', listener);
  },
  onFocusAgent: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('schai:focus-agent', listener);
    return () => ipcRenderer.removeListener('schai:focus-agent', listener);
  },
  onBrowserDataChanged: (cb) => {
    const listener = (_e, kind) => cb(kind);
    ipcRenderer.on('schai:browser-data-changed', listener);
    return () => ipcRenderer.removeListener('schai:browser-data-changed', listener);
  },
  onChromeToast: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:chrome-toast', listener);
    return () => ipcRenderer.removeListener('schai:chrome-toast', listener);
  },
  onDownloadStarted: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('schai:download-started', listener);
    return () => ipcRenderer.removeListener('schai:download-started', listener);
  },
  onBookmarksUpdated: (cb) => {
    const listener = (_e, items) => cb(items);
    ipcRenderer.on('schai:bookmarks-updated', listener);
    return () => ipcRenderer.removeListener('schai:bookmarks-updated', listener);
  },
});
