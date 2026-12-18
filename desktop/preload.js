const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dioverlayDesktop', {
  info: () => ipcRenderer.invoke('dio:info'),
  start: cfg => ipcRenderer.invoke('dio:start', cfg),
  stop: id => ipcRenderer.invoke('dio:stop', id),
  open: url => ipcRenderer.invoke('dio:open', url),
  onCmd: cb => ipcRenderer.on('dio:cmd', (_e, m) => cb(m)),
  streamStart: cfg => ipcRenderer.invoke('dio:stream-start', cfg),
  streamData: buf => ipcRenderer.send('dio:stream-data', buf),
  streamStop: () => ipcRenderer.invoke('dio:stream-stop'),
  onStreamStatus: cb => ipcRenderer.on('dio:stream-status', (_e, m) => cb(m))
});
