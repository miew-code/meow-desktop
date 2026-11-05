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
  // Кнопка обновления в углу виджета — триггерит pollWidgets() в main
  refresh: () => ipcRenderer.send('widget:refresh'),
  // v2.2.0: кнопка-булавка — toggle alwaysOnTop (закрепить поверх окон)
  togglePin: () => ipcRenderer.invoke('widget:toggle-pin'),
  // v2.2.4: перетаскивание окна через JS (вместо -webkit-app-region: drag,
  // которое перехватывало ПКМ). mousedown на .widget → startDrag в main,
  // main сам двигает окно по screen-координатам.
  startDrag: (dx, dy) => ipcRenderer.send('widget:drag', dx, dy),
  endDrag: () => ipcRenderer.send('widget:drag-end'),
  onTaskUpdate: (callback) => {
    const handler = (_event, task) => callback(task)
    ipcRenderer.on('task:update', handler)
    return () => ipcRenderer.removeListener('task:update', handler)
  },
  // v2.2.3: тостер из main process (контекстное меню шлёт ошибки сюда)
  onToast: (callback) => {
    const handler = (_event, msg) => callback(msg)
    ipcRenderer.on('widget:toast', handler)
    return () => ipcRenderer.removeListener('widget:toast', handler)
  },
})
