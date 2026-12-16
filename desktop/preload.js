const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dioverlayDesktop', {
  info: () => ipcRenderer.invoke('dio:info'),
  start: cfg => ipcRenderer.invoke('dio:start', cfg),
  stop: id => ipcRenderer.invoke('dio:stop', id),
  open: url => ipcRenderer.invoke('dio:open', url),
  onCmd: cb => ipcRenderer.on('dio:cmd', (_e, m) => cb(m))
});
