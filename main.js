const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require('electron')
const path = require('path')

// URL веб-борды (с basic-auth)
const MEOW_URL = 'https://meow:0000@miew.ru'

let mainWindow = null
let tray = null
let isQuiting = false
let widgetWindows = new Map() // taskId → BrowserWindow

// Автозапуск — с защитой от ошибок (не крашим если не работает)
let autoLauncher = null
try {
  const AutoLaunch = require('auto-launch')
  autoLauncher = new AutoLaunch({ name: 'мяу', path: app.getPath('exe') })
  autoLauncher.isEnabled().then((isEnabled) => {
    if (!isEnabled) autoLauncher.enable().catch(() => {})
  }).catch(() => {})
} catch (e) {
  console.log('[auto-launch] не работает, пропускаем')
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 720,
    minWidth: 360,
    minHeight: 500,
    frame: false,
    show: true,
    skipTaskbar: true,
    resizable: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  })

  mainWindow.loadURL(MEOW_URL)

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url !== MEOW_URL) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  mainWindow.on('close', (event) => {
    if (!isQuiting) {
      event.preventDefault()
      mainWindow.hide()
    }
  })
}

// ─── Виджеты на рабочий стол ───

function createWidget(taskId) {
  if (widgetWindows.has(taskId)) return // уже открыт

  const widget = new BrowserWindow({
    width: 240,
    height: 360,
    minWidth: 180,
    minHeight: 260,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  })

  widget.loadFile(path.join(__dirname, 'widget', 'index.html'), {
    query: { taskId },
  })

  widget.once('ready-to-show', () => {
    widget.show()
  })

  // IPC: закрыть виджет (из контекстного меню)
  ipcMain.on('close-widget', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) {
      // Находим taskId этого виджета и удаляем из Map
      for (const [tid, w] of widgetWindows) {
        if (w === win) {
          widgetWindows.delete(tid)
          break
        }
      }
      win.close()
    }
  })

  widget.on('closed', () => {
    for (const [tid, w] of widgetWindows) {
      if (w === widget) {
        widgetWindows.delete(tid)
        break
      }
    }
  })

  widgetWindows.set(taskId, widget)
}

// Опрос API: показать виджеты для todo-задач
async function pollWidgets() {
  try {
    const r = await fetch(`${MEOW_URL}/api/tasks?category=household`)
    const j = await r.json()
    const todoTasks = (j.tasks || []).filter(t => t.status === 'todo')

    // Создать виджеты для новых todo-задач
    for (const task of todoTasks) {
      if (!widgetWindows.has(task.id)) {
        createWidget(task.id)
      }
    }

    // Закрыть виджеты для задач, которые больше не в todo
    for (const [taskId, win] of widgetWindows) {
      const stillTodo = todoTasks.find(t => t.id === taskId)
      if (!stillTodo) {
        win.close()
        widgetWindows.delete(taskId)
      }
    }
  } catch (e) {
    console.error('[widgets] poll error', e)
  }
}

// ─── Tray ───

function createTray() {
  // Используем ico для Windows tray
  const iconPath = path.join(__dirname, 'build', 'icon-tray.png')
  let trayIcon = nativeImage.createFromPath(iconPath)
  if (trayIcon.isEmpty()) {
    // Если не загрузилось — пробуем 16x16
    trayIcon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon-16.png'))
  }
  tray = new Tray(trayIcon)
  tray.setToolTip('мяу')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Показать',
      click: () => {
        if (mainWindow) {
          mainWindow.show()
          mainWindow.focus()
        }
      },
    },
    {
      label: 'Скрыть',
      click: () => {
        if (mainWindow) mainWindow.hide()
      },
    },
    { type: 'separator' },
    {
      label: 'Обновить виджеты',
      click: () => pollWidgets(),
    },
    {
      label: 'Автозапуск',
      type: 'checkbox',
      checked: false,
      click: (menuItem) => {
        if (!autoLauncher) return
        autoLauncher.isEnabled().then((enabled) => {
          if (enabled) {
            autoLauncher.disable()
            menuItem.checked = false
          } else {
            autoLauncher.enable()
            menuItem.checked = true
          }
        }).catch(() => {})
      },
    },
    { type: 'separator' },
    {
      label: 'Выход',
      click: () => {
        isQuiting = true
        app.quit()
      },
    },
  ])

  tray.setContextMenu(contextMenu)

  tray.on('click', () => {
    if (!mainWindow) return
    if (mainWindow.isVisible()) {
      mainWindow.hide()
    } else {
      mainWindow.show()
      mainWindow.focus()
    }
  })

  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show()
      mainWindow.focus()
    }
  })
}

// ─── App lifecycle ───

app.whenReady().then(() => {
  createWindow()
  createTray()

  // Опрос виджетов каждые 30 секунд
  pollWidgets()
  setInterval(pollWidgets, 30000)
})

app.on('window-all-closed', (event) => {
  event.preventDefault()
})

app.on('activate', () => {
  if (mainWindow) {
    mainWindow.show()
    mainWindow.focus()
  }
})

app.on('before-quit', () => {
  isQuiting = true
})
