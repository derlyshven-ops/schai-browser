'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (action, data) => ipcRenderer.invoke('schai:portrait', action, data);
contextBridge.exposeInMainWorld('studio', {
  onSuspend: fn => {ipcRenderer.on('schai:portrait-suspend',()=>fn());},
  full: () => call('full'),
  scene: data => call('scene',data),
  timed: text => call('timed',text),
  voice: text => call('voice',text),
  start: options => call('start',options),
  frame: frame => call('frame',frame),
  finish: () => call('finish'),
  save: () => call('save'),
  discard: () => call('discard'),
  cancel: () => call('cancel'),
  character: () => call('character')
});
