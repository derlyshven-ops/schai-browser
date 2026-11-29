'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('schaiNtp', {
  theme: () => ipcRenderer.invoke('schai:ntp-theme'),
  onTheme: (cb) => {
    const listener = (_e, theme) => cb(theme);
    ipcRenderer.on('schai:chrome-theme', listener);
    return () => ipcRenderer.removeListener('schai:chrome-theme', listener);
  },
  ask: (text) => ipcRenderer.invoke('schai:ntp-ask', text),
  openSystemAgent: (text) => ipcRenderer.invoke('schai:ntp-system', text),
  openUrl: (url) => ipcRenderer.invoke('schai:ntp-open', url),
  bookmarksList: () => ipcRenderer.invoke('schai:bookmarks-list'),
  bookmarksAdd: (row) => ipcRenderer.invoke('schai:bookmarks-add', row || null),
  bookmarksRemove: (id) => ipcRenderer.invoke('schai:bookmarks-remove', id),
  bookmarksRename: (id, title) =>
    ipcRenderer.invoke('schai:bookmarks-rename', { id, title }),
  bookmarksReorder: (fromId, toId) =>
    ipcRenderer.invoke('schai:bookmarks-reorder', { fromId, toId }),
  openBookmarksModal: () => ipcRenderer.invoke('schai:open-bookmarks-modal'),
  onBookmarksUpdated: (cb) => {
    const listener = (_e, items) => cb(items);
    ipcRenderer.on('schai:bookmarks-updated', listener);
    return () => ipcRenderer.removeListener('schai:bookmarks-updated', listener);
  },
});
