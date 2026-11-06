// Preload окна первого входа: только contextBridge + ipcRenderer (совместимо с sandbox: true)
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('loginAPI', {
  submit: (user, pass) => ipcRenderer.invoke('login:submit', user, pass),
  onInit: (cb) => ipcRenderer.on('page:init', (_e, data) => cb(data)),
})
