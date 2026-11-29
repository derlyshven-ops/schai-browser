'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('schaiAutofill', {
  setHeight: (height) => ipcRenderer.invoke('schai:autofill-overlay-height', height),
  pick: (id) => ipcRenderer.invoke('schai:autofill-overlay-pick', { id }),
  close: () => ipcRenderer.invoke('schai:autofill-overlay-close'),
  onRender: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('schai:autofill-render', listener);
    return () => ipcRenderer.removeListener('schai:autofill-render', listener);
  },
});
