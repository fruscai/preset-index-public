'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState:    ()      => ipcRenderer.invoke('state:get'),
  addFolders:  ()      => ipcRenderer.invoke('folders:add'),
  removeRoot:  (root)  => ipcRenderer.invoke('folders:remove', root),
  resetRoots:  ()      => ipcRenderer.invoke('folders:reset'),
  startScan:   ()      => ipcRenderer.invoke('scan:start'),
  reveal:      (p)     => ipcRenderer.invoke('reveal', p),
  copy:        (t)     => ipcRenderer.invoke('copy', t),
  startDrag:   (p)     => ipcRenderer.send('drag', p),

  onProgress:  (fn)    => ipcRenderer.on('scan:progress', (_e, d) => fn(d)),
  onDone:      (fn)    => ipcRenderer.on('scan:done', (_e, d) => fn(d)),
  onError:     (fn)    => ipcRenderer.on('scan:error', (_e, d) => fn(d)),
});
