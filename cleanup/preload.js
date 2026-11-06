const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('cleanupAPI', {
  scan: () => ipcRenderer.invoke('cleanup:scan'),
  cleanGhosts: () => ipcRenderer.invoke('cleanup:ghosts'),
  deleteExes: (files) => ipcRenderer.invoke('cleanup:delete-exes', files),
  uninstall: (opts) => ipcRenderer.invoke('cleanup:uninstall', opts),
})
