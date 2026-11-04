// Preload для виджета на рабочий стол
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  closeWidget: () => ipcRenderer.send('close-widget'),
  completeTask: (taskId) => ipcRenderer.invoke('complete-task', taskId),
  postponeTask: (taskId) => ipcRenderer.invoke('postpone-task', taskId),
  // B10: виджет не делает своих HTTP-запросов — просит таск у main и слушает обновления
  requestTask: (taskId) => ipcRenderer.invoke('get-task', taskId),
  // Стикеры персонажей лежат на сервере за basic-auth — <img> не шлёт
  // Authorization, main скачивает сам и отдаёт data-URL
  getResource: (pathname) => ipcRenderer.invoke('get-resource', pathname),
  onTaskUpdate: (callback) => {
    const handler = (_event, task) => callback(task)
    ipcRenderer.on('task:update', handler)
    return () => ipcRenderer.removeListener('task:update', handler)
  },
})
