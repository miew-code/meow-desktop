// Прелоад окна обновления: только cancel + события прогресса.
// Креды и сеть живут в main-процессе — тут только рендер статуса.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('updateAPI', {
  cancel: () => ipcRenderer.send('update:cancel'),
  onProgress: (cb) => ipcRenderer.on('update:progress', (_e, data) => cb(data)),
  onError: (cb) => ipcRenderer.on('update:error', (_e, msg) => cb(msg)),
  onInit: (cb) => ipcRenderer.on('page:init', (_e, data) => cb(data)),
})
