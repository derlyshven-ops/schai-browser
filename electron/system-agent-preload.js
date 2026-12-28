'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');
const { exposeSchaiBrowser } = require('./schai-browser-bridge');

try {
  exposeSchaiBrowser(String(location.href || 'schai://agent'));
} catch (_) {
  exposeSchaiBrowser('schai://agent');
}

contextBridge.exposeInMainWorld('schaiSystem', {
  platform: process.platform,
  automation: input => ipcRenderer.invoke('schai:system-automation',input),
  cloud: (input) => ipcRenderer.invoke('schai:system-cloud', input),
  onCloudReset: cb => ipcRenderer.on('schai:cloud-reset', () => cb()),
  listTabs: () => ipcRenderer.invoke('schai:system-tabs'),
  showPage: id => ipcRenderer.invoke('schai:system-show-page', id),
  ask: (payload) => ipcRenderer.invoke('schai:system-ask', payload),
  // Боты мессенджера schai.ru (Делегат корпоративного портала и др.) — чат как в мессенджере.
  bots: () => ipcRenderer.invoke('schai:system-bots'),
  botHistory: (payload) => ipcRenderer.invoke('schai:system-bot-history', payload || {}),
  botSend: (payload) => ipcRenderer.invoke('schai:system-bot-send', payload || {}),
  pickFiles: () => ipcRenderer.invoke('schai:system-pick-files'),
  describeFiles: (paths) => ipcRenderer.invoke('schai:system-describe-files', Array.isArray(paths) ? paths : []),
  readDocument: (filePath) => ipcRenderer.invoke('schai:system-read-document', String(filePath || '')),
  previewFile: (target) =>
    ipcRenderer.invoke(
      'schai:system-preview-file',
      target && typeof target === 'object' ? { path: String(target.path || ''), hostId: target.hostId || '' } : String(target || '')
    ),
  openPath: (filePath) => ipcRenderer.invoke('schai:system-open-path', String(filePath || '')),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (_) {
      return '';
    }
  },
  cancel: () => ipcRenderer.invoke('schai:system-ask-cancel'),
  getConfig: () => ipcRenderer.invoke('schai:system-config'),
  setAgentPlugin: (id, enabled) => ipcRenderer.invoke('schai:system-set-agent-plugin', id, enabled),
  usage: () => ipcRenderer.invoke('schai:usage'),
  onChromeTheme: (cb) => {
    const listener = (_e, theme) => cb(theme);
    ipcRenderer.on('schai:chrome-theme', listener);
    return () => ipcRenderer.removeListener('schai:chrome-theme', listener);
  },
  cloudRuModels: () => ipcRenderer.invoke('schai:system-cloudru-models'),
  routerModels: () => ipcRenderer.invoke('schai:system-router-models'),
  saveExternalProvider: (form) => ipcRenderer.invoke('schai:system-external-provider-save', form),
  changeExternalProvider: (payload) => ipcRenderer.invoke('schai:system-external-provider-change', payload),
  setModel: (model) => ipcRenderer.invoke('schai:system-set-model', model),
  setApproval: (mode) => ipcRenderer.invoke('schai:system-set-approval', mode),
  setApiKey: (apiKey) => ipcRenderer.invoke('schai:system-set-api-key', apiKey),
  clearApiKey: () => ipcRenderer.invoke('schai:system-clear-api-key'),
  openDirector: () => ipcRenderer.invoke('schai:system-open-browser', { url: require('./director/contract').PAGE_URL }),
  openInBrowser: (payload) => ipcRenderer.invoke('schai:system-open-browser', payload || {}),
  listConversations: (payload) =>
    ipcRenderer.invoke('schai:system-conversations', payload || {}),
  getConversation: (id) => ipcRenderer.invoke('schai:system-conversation-get', id || null),
  newConversation: () => ipcRenderer.invoke('schai:system-conversation-new'),
  openConversation: (id) => ipcRenderer.invoke('schai:system-conversation-open', id),
  renameConversation: (id, title) =>
    ipcRenderer.invoke('schai:system-conversation-rename', { id, title }),
  deleteConversation: (id) => ipcRenderer.invoke('schai:system-conversation-delete', id),
  listProjects: () => ipcRenderer.invoke('schai:system-projects'),
  openProject: (id) => ipcRenderer.invoke('schai:system-project-open', id),
  openProjectFolder: () => ipcRenderer.invoke('schai:system-project-open-folder'),
  createProjectWorktree: (name) => ipcRenderer.invoke('schai:system-project-create-worktree', { name }),
  createProjectFolder: (payload) =>
    ipcRenderer.invoke('schai:system-project-create-folder', payload || {}),
  addProjectSsh: (payload) => ipcRenderer.invoke('schai:system-project-add-ssh', payload || {}),
  renameProject: (id, title) =>
    ipcRenderer.invoke('schai:system-project-rename', { id, title }),
  removeProject: (id) => ipcRenderer.invoke('schai:system-project-remove', id),
  pickWorkspace: () => ipcRenderer.invoke('schai:system-pick-workspace'),
  sshList: () => ipcRenderer.invoke('schai:system-ssh-list'),
  sshUpsert: (host) => ipcRenderer.invoke('schai:system-ssh-upsert', host),
  sshTest: (hostId, opts = {}) => ipcRenderer.invoke('schai:system-ssh-test', { hostId: String(hostId || ''), quiet: !!opts.quiet }),
  sshRemove: (id) => ipcRenderer.invoke('schai:system-ssh-remove', id),
  getMemory: () => ipcRenderer.invoke('schai:system-memory-get'),
  saveMemory: (patch) => ipcRenderer.invoke('schai:system-memory-save', patch),
  readClipboard: () => ipcRenderer.invoke('schai:system-clipboard-read'),

  ideListDir: (dirPath) => ipcRenderer.invoke('schai:ide-list-dir', dirPath),
  ideReadFile: (filePath) => ipcRenderer.invoke('schai:ide-read-file', filePath),
  ideWriteFile: (path, content) => ipcRenderer.invoke('schai:ide-write-file', { path, content }),
  ideRevealInFolder: (filePath) => ipcRenderer.invoke('schai:ide-reveal-in-folder', filePath),
  ideSftpList: (hostId, path) => ipcRenderer.invoke('schai:ide-sftp-list', { hostId, path }),
  ideSftpRead: (hostId, path) => ipcRenderer.invoke('schai:ide-sftp-read', { hostId, path }),
  ideSftpWrite: (hostId, path, content) =>
    ipcRenderer.invoke('schai:ide-sftp-write', { hostId, path, content }),

  composerParse: (text) => ipcRenderer.invoke('schai:ide-composer-parse', text),
  composerPreview: (payload) => ipcRenderer.invoke('schai:ide-composer-preview', payload),
  composerApply: (payload) => ipcRenderer.invoke('schai:ide-composer-apply', payload),
  indexBuild: () => ipcRenderer.invoke('schai:ide-index-build'),
  indexSearch: (query) => ipcRenderer.invoke('schai:ide-index-search', query),
  completions: (prefix) => ipcRenderer.invoke('schai:ide-completions', prefix),
  gitStatus: () => ipcRenderer.invoke('schai:ide-git-status'),
  gitDiff: (payload) => ipcRenderer.invoke('schai:ide-git-diff', payload || {}),
  gitCommit: (message) => ipcRenderer.invoke('schai:ide-git-commit', message),
  gitLog: (limit) => ipcRenderer.invoke('schai:ide-git-log', limit),
  gitPr: (payload) => ipcRenderer.invoke('schai:ide-git-pr', payload || {}),
  clientStatus: (accounts) => ipcRenderer.invoke('schai:client-status',accounts===true),
  clientInstall: id => ipcRenderer.invoke('schai:client-install',id),
  termCreate: (payload) => ipcRenderer.invoke('schai:ide-term-create', payload || {}),
  termResize: (id,cols,rows) => ipcRenderer.invoke('schai:ide-term-resize',{id,cols,rows}),
  termWrite: (id, data) => ipcRenderer.invoke('schai:ide-term-write', { id, data }),
  termRun: (id, command) => ipcRenderer.invoke('schai:ide-term-run', { id, command }),
  termKill: (id) => ipcRenderer.invoke('schai:ide-term-kill', id),
  termList: () => ipcRenderer.invoke('schai:ide-term-list'),
  checkpoints: () => ipcRenderer.invoke('schai:ide-checkpoints'),
  checkpointRestore: (id) => ipcRenderer.invoke('schai:ide-checkpoint-restore', id),
  rulesGet: () => ipcRenderer.invoke('schai:ide-rules-get'),
  rulesSave: (patch) => ipcRenderer.invoke('schai:ide-rules-save', patch),
  mcpList: sync => ipcRenderer.invoke('schai:ide-mcp-list',sync===true),
  mcpSet: (id, enabled) => ipcRenderer.invoke('schai:ide-mcp-set', { id, enabled }),
  mcpAdd: (server) => ipcRenderer.invoke('schai:ide-mcp-add', server),
  mcpProbe: (serverId) => ipcRenderer.invoke('schai:ide-mcp-probe', serverId),
  mcpCall: (serverId, tool, args) =>
    ipcRenderer.invoke('schai:ide-mcp-call', { serverId, tool, args }),
  mcpResources: (serverId) => ipcRenderer.invoke('schai:ide-mcp-resources', serverId),
  mcpResourceRead: (serverId, uri) =>
    ipcRenderer.invoke('schai:ide-mcp-resource-read', { serverId, uri }),
  mcpPrompts: (serverId) => ipcRenderer.invoke('schai:ide-mcp-prompts', serverId),
  lspStatus: () => ipcRenderer.invoke('schai:ide-lsp-status'),
  lspOpen: (payload) => ipcRenderer.invoke('schai:ide-lsp-open', payload || {}),
  lspCompletion: (payload) => ipcRenderer.invoke('schai:ide-lsp-completion', payload || {}),
  lspHover: (payload) => ipcRenderer.invoke('schai:ide-lsp-hover', payload || {}),
  lspDefinition: (payload) => ipcRenderer.invoke('schai:ide-lsp-definition', payload || {}),
  ideLayoutGet: () => ipcRenderer.invoke('schai:ide-layout-get'),
  ideLayoutSave: (layout) => ipcRenderer.invoke('schai:ide-layout-save', layout),
  bgList: () => ipcRenderer.invoke('schai:ide-bg-list'),
  bgStart: (payload) => ipcRenderer.invoke('schai:ide-bg-start', payload || {}),
  contextResolve: (mentions) => ipcRenderer.invoke('schai:ide-context-resolve', mentions),
  inlineEdit: (payload) => ipcRenderer.invoke('schai:ide-inline-edit', payload || {}),

  onChatEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('schai:system-chat-event', listener);
    return () => ipcRenderer.removeListener('schai:system-chat-event', listener);
  },
  onPhoneChat: (cb) => {
    const listener = (_event, id) => cb(id);
    ipcRenderer.on('schai:phone-chat', listener);
    return () => ipcRenderer.removeListener('schai:phone-chat', listener);
  },
  onSettingsPane: (cb) => {
    const listener = (_event, pane) => cb(pane);
    ipcRenderer.on('schai:system-settings-pane', listener);
    return () => ipcRenderer.removeListener('schai:system-settings-pane', listener);
  },
  onSeedQuery: (cb) => {
    const listener = (_event, text) => cb(text);
    ipcRenderer.on('schai:system-seed-query', listener);
    return () => ipcRenderer.removeListener('schai:system-seed-query', listener);
  },
  onIdeFileEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('schai:ide-file-event', listener);
    return () => ipcRenderer.removeListener('schai:ide-file-event', listener);
  },
  onClientProgress: cb => {
    const listener=(_event,payload)=>cb(payload);
    ipcRenderer.on('schai:client-progress',listener);
    return ()=>ipcRenderer.removeListener('schai:client-progress',listener);
  },
  onTermEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('schai:ide-term-event', listener);
    return () => ipcRenderer.removeListener('schai:ide-term-event', listener);
  },
  onBgEvent: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('schai:ide-bg-event', listener);
    return () => ipcRenderer.removeListener('schai:ide-bg-event', listener);
  },
});
