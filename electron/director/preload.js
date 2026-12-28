'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const { isDirectorRoute, CHANNELS } = require('./contract');

function exposeDirectorBridge() {
  if (process.isMainFrame !== true || !isDirectorRoute(window.location.href)) return;
  const invoke = (channel, ...args) => {
    if (!isDirectorRoute(window.location.href)) return Promise.resolve({ ok: false, code: 'wrong-page', error: 'Откройте раздел «Blender» в Schai GPT.' });
    return ipcRenderer.invoke(channel, ...args);
  };
  contextBridge.exposeInMainWorld('schaiDirector', {
    capability: () => invoke(CHANNELS.capability),
    render: (project) => invoke(CHANNELS.render, project),
    cancel: () => invoke(CHANNELS.cancel),
  });
}
module.exports = { exposeDirectorBridge };
