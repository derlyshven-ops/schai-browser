'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const { questionUsesPage, suppressWebSearch } = require('./browser/page-read-intent');
const { isAgentPanelOrigin } = require('./agent-panel-origin');

function exposeSchaiDesktop(opts) {
  const agent = !!(opts && opts.agent);
  try {
    contextBridge.exposeInMainWorld('schaiDesktop', {
      browser: true,
      agent,
      downloadUrl: 'https://browser.schai.ru/',
    });
  } catch (_) {
    /* already exposed on this world */
  }
  return true;
}

function exposeSchaiBrowser(href) {
  if (href && !isAgentPanelOrigin(href)) return false;
  exposeSchaiDesktop({ agent: true });
  const api = {
    version: String(process.env.SCHAI_BROWSER_BRIDGE || '1'),
    // opts.reason === 'after-action': служебный снимок после клика/заполнения (в журнале отдельной меткой).
    readPage: (opts) => ipcRenderer.invoke('schai:page-read', opts && typeof opts === 'object' ? { reason: String(opts.reason || '') } : undefined),
    click: (ref) => ipcRenderer.invoke('schai:page-click', { ref }),
    type: (ref, text) => ipcRenderer.invoke('schai:page-type', { ref, text }),
    fill: (fields) => ipcRenderer.invoke('schai:page-fill', { fields: Array.isArray(fields) ? fields : [] }),
    waitFor: (opts) => ipcRenderer.invoke('schai:page-wait', opts || {}),
    currentUrl: () => ipcRenderer.invoke('schai:page-url'),
    // Открыть сайт в новой вкладке рядом с панелью; результат — страница после загрузки (как readPage).
    open: (url) => ipcRenderer.invoke('schai:page-open', { url: String(url || '') }),
    status: () => ipcRenderer.invoke('schai:page-status'),
    questionUsesPage: (text) => questionUsesPage(String(text || '').slice(0, 4000), ''),
    suppressWebSearch,
    contextForQuestion: (text) => ipcRenderer.invoke('schai:page-chat-context', String(text || '').slice(0, 4000)),
    setPageControl: (on) => ipcRenderer.invoke('schai:set-agent-page-control', !!on),
    drive: (text) => ipcRenderer.invoke('schai:page-drive', { text }),
  };
  try {
    contextBridge.exposeInMainWorld('schaiBrowser', api);
  } catch (_) {
    /* already exposed on this world */
  }
  return true;
}

module.exports = { exposeSchaiBrowser, exposeSchaiDesktop };
