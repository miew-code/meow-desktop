// Preload для главного окна (борда meow-app)
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('win', {
  minimize: () => ipcRenderer.send('win:minimize'),
  hide: () => ipcRenderer.send('win:hide'),
  // Открыть виджет для конкретной задачи (клик по карточке на борде).
  // С v2.5.0 вызывается нативной кнопкой StickyNote в task-card.tsx (meow-app),
  // которая видна только внутри десктопа — сюда прокидывается через window.win.
  showWidget: (taskId) => ipcRenderer.send('board:show-widget', taskId),
})
