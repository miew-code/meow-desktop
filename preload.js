// Preload для главного окна (борда meow-app)
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('win', {
  minimize: () => ipcRenderer.send('win:minimize'),
  hide: () => ipcRenderer.send('win:hide'),
  // v2.4.4: открыть виджет для конкретной задачи (с борды)
  showWidget: (taskId) => ipcRenderer.send('board:show-widget', taskId),
})
