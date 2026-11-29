'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('schaiVpn', {
  get: () => ipcRenderer.invoke('schai:vpn-get'),
  set: (patch) => ipcRenderer.invoke('schai:vpn-set', patch || {}),
  checkIp: () => ipcRenderer.invoke('schai:vpn-check-ip'),
});
