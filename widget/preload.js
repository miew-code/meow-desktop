// Preload для виджета на рабочий стол
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  closeWidget: () => ipcRenderer.send('close-widget'),
  completeTask: (taskId) => ipcRenderer.invoke('complete-task', taskId),
  postponeTask: (taskId) => ipcRenderer.invoke('postpone-task', taskId),
})
