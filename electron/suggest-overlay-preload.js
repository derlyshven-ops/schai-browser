'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('schaiSuggest', {
  setHeight: (height) => ipcRenderer.invoke('schai:suggest-overlay-height', height),
  pick: (target) => ipcRenderer.invoke('schai:suggest-pick', target),
  pointer: () => ipcRenderer.invoke('schai:suggest-pointer'),
  close: () => ipcRenderer.invoke('schai:suggest-close'),
  onRender: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:suggest-render', listener);
    return () => ipcRenderer.removeListener('schai:suggest-render', listener);
  },
  onHighlight: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:suggest-highlight', listener);
    return () => ipcRenderer.removeListener('schai:suggest-highlight', listener);
  },
});
