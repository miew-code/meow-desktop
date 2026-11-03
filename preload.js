// Preload для главного окна (борда meow-app)
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('win', {
  minimize: () => ipcRenderer.send('win:minimize'),
  hide: () => ipcRenderer.send('win:hide'),
})
