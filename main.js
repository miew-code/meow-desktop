const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require('electron')
const path = require('path')

// API: без basic-auth в URL (fetch её игнорирует), через заголовок
const MEOW_API = 'https://miew.ru'
const AUTH_HEADER = 'Basic ' + Buffer.from('meow:0000').toString('base64')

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

// Универсальный помощник для запросов к API
async function api(pathname, options = {}) {
  const r = await fetch(`${MEOW_API}${pathname}`, {
    ...options,
    headers: {
      Authorization: AUTH_HEADER,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  })
  return r
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 720,
    minWidth: 360,
    minHeight: 500,
    frame: false,
    titleBarStyle: 'hidden',
    show: true,
    skipTaskbar: true,
    resizable: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  mainWindow.loadURL(MEOW_API)

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(MEOW_API)) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  // Кастомный titlebar (минимизировать / закрыть) — вставляем на страницу после загрузки
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.insertCSS(`
      .meow-titlebar {
        position: fixed;
        top: 0; left: 0; right: 0;
        height: 32px;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        -webkit-app-region: drag;
        z-index: 99999;
        background: transparent;
        pointer-events: none;
      }
      .meow-titlebar button {
        -webkit-app-region: no-drag;
        pointer-events: auto;
        width: 36px;
        height: 28px;
        border: none;
        background: transparent;
        color: #8B5E83;
        font-size: 16px;
        font-family: system-ui, sans-serif;
        cursor: pointer;
        border-radius: 6px;
        margin-right: 4px;
        line-height: 1;
      }
      .meow-titlebar button:hover {
        background: rgba(255,180,220,0.3);
      }
      .meow-titlebar button.meow-close:hover {
        background: rgba(255,100,140,0.35);
        color: #C2185B;
      }
    `)
    mainWindow.webContents.executeJavaScript(`
      if (!document.querySelector('.meow-titlebar')) {
        const bar = document.createElement('div');
        bar.className = 'meow-titlebar';
        bar.innerHTML =
          '<button id="meow-min" title="Свернуть">\\u2013</button>' +
          '<button id="meow-close" class="meow-close" title="Скрыть в трей">\\u00d7</button>';
        document.body.appendChild(bar);
        document.getElementById('meow-min').onclick = () => window.win && window.win.minimize();
        document.getElementById('meow-close').onclick = () => window.win && window.win.hide();
      }
    `).catch(() => {})
  })

  mainWindow.on('close', (event) => {
    if (!isQuiting) {
      event.preventDefault()
      mainWindow.hide()
    }
  })
}

// ─── IPC: главное окно ───

ipcMain.on('win:minimize', () => {
  if (mainWindow) mainWindow.minimize()
})

ipcMain.on('win:hide', () => {
  if (mainWindow) mainWindow.hide()
})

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
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'widget', 'preload.js'),
    },
  })

  widget.loadFile(path.join(__dirname, 'widget', 'index.html'), {
    query: { taskId },
  })

  widget.once('ready-to-show', () => {
    widget.show()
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

// IPC: закрыть виджет (из контекстного меню)
ipcMain.on('close-widget', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win) {
    for (const [tid, w] of widgetWindows) {
      if (w === win) {
        widgetWindows.delete(tid)
        break
      }
    }
    win.close()
  }
})

// IPC: отметить задачу выполненной
ipcMain.handle('complete-task', async (event, taskId) => {
  try {
    await api(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'done' }),
    })
    // Виджет закроется сам при следующем опросе (статус больше не todo)
    return { ok: true }
  } catch (e) {
    console.error('[complete-task]', e)
    return { ok: false, error: String(e) }
  }
})

// IPC: отложить задачу на 30 минут
ipcMain.handle('postpone-task', async (event, taskId) => {
  try {
    const dueAt = new Date(Date.now() + 30 * 60 * 1000).toISOString()
    await api(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ dueAt }),
    })
    return { ok: true }
  } catch (e) {
    console.error('[postpone-task]', e)
    return { ok: false, error: String(e) }
  }
})

// Опрос API: показать виджеты для todo-задач
async function pollWidgets() {
  try {
    const r = await api('/api/tasks?category=household')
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
  const iconPath = path.join(__dirname, 'build', 'icon-tray.png')
  let trayIcon = nativeImage.createFromPath(iconPath)
  if (trayIcon.isEmpty()) {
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
