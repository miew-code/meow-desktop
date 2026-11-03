const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require('electron')
const path = require('path')

// API: без basic-auth в URL (fetch её игнорирует), через заголовок.
// Креды можно переопределить env (MEOW_BASE_URL / MEOW_BASIC_USER / MEOW_BASIC_PASS),
// по умолчанию — прод miew.ru. В exe креды вшиты (см. TODO: окно первого входа).
const MEOW_API = process.env.MEOW_BASE_URL || 'https://miew.ru'
const MEOW_BASIC_USER = process.env.MEOW_BASIC_USER || 'meow'
const MEOW_BASIC_PASS = process.env.MEOW_BASIC_PASS || '0000'
const AUTH_HEADER = 'Basic ' + Buffer.from(MEOW_BASIC_USER + ':' + MEOW_BASIC_PASS).toString('base64')

const IS_DEV = process.argv.includes('--dev')

let mainWindow = null
let tray = null
let isQuiting = false
let widgetWindows = new Map() // taskId → BrowserWindow
let lastTasksCache = [] // последний опрос API (todo tasks) — отдаём виджетам по запросу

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
      sandbox: true, // B15: defense-in-depth для preload
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  mainWindow.loadURL(MEOW_API)

  // B7: если miew.ru недоступен — показываем сообщение об ошибке вместо белого экрана
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, _url, isMainFrame) => {
    if (!isMainFrame) return // игнорируем ошибки подресурсов (картинки, шрифты)
    console.error('[main] did-finish-load failed', errorCode, errorDescription)
    const html = `<div style="font-family:system-ui,sans-serif;text-align:center;padding:48px;color:#8B5E83;background:#FFF5F7;height:100vh;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:16px;">` +
      `<h1 style="font-size:22px;color:#C2185B;margin:0">ня... не получается достучаться до miew.ru</h1>` +
      `<p style="font-size:13px;color:#8B5E83;margin:0">Ошибка ${errorCode}: ${errorDescription || 'неизвестно'}</p>` +
      `<button onclick="location.reload()" style="margin-top:8px;padding:10px 20px;border:none;border-radius:8px;background:#FFB3D9;color:#4A2C4D;font-weight:600;cursor:pointer;font-size:14px;">Попробовать снова</button>` +
      `</div>`
    mainWindow.webContents.executeJavaScript(`document.open(); document.write(${JSON.stringify(html)}); document.close();`).catch(() => {})
  })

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

    // B14: в dev-режиме открываем DevTools
    if (IS_DEV) {
      mainWindow.webContents.openDevTools({ mode: 'detach' })
    }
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

// B10: виджет запрашивает свой таск из кэша при старте (не делает свой HTTP-запрос)
ipcMain.handle('get-task', async (_event, taskId) => {
  if (!taskId) return null
  return lastTasksCache.find(t => String(t.id) === String(taskId)) || null
})

// ─── Виджеты на рабочий стол ───

function createWidget(taskId, initialTask) {
  if (widgetWindows.has(taskId)) return // уже открыт

  // B5: позиция со сдвигом, чтобы виджеты не стакались в одной точке
  const offset = (widgetWindows.size % 8) * 30
  const widget = new BrowserWindow({
    width: 240,
    height: 360,
    minWidth: 180,
    minHeight: 260,
    x: 120 + offset,
    y: 120 + offset,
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
      sandbox: true, // B15
      preload: path.join(__dirname, 'widget', 'preload.js'),
    },
  })

  widget.loadFile(path.join(__dirname, 'widget', 'index.html'), {
    query: { taskId: String(taskId) },
  })

  widget.once('ready-to-show', () => {
    widget.show()
  })

  // B10: после загрузки рендерера пушим ему актуальный таск из кэша
  widget.webContents.on('did-finish-load', () => {
    const fresh = lastTasksCache.find(t => String(t.id) === String(taskId))
    const task = fresh || initialTask
    if (task) widget.webContents.send('task:update', task)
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
    pollWidgets() // B4: сразу обновим виджеты — выполненный закроется сам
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
    pollWidgets() // B4: сразу пушим виджету новый dueAt
    return { ok: true }
  } catch (e) {
    console.error('[postpone-task]', e)
    return { ok: false, error: String(e) }
  }
})

// Опрос API: показать виджеты для todo-задач + B10: пушить данные в виджеты
async function pollWidgets() {
  try {
    const r = await api('/api/tasks?category=household')
    const j = await r.json()
    const todoTasks = (j.tasks || []).filter(t => t.status === 'todo')
    lastTasksCache = todoTasks

    // Создать виджеты для новых todo-задач
    for (const task of todoTasks) {
      if (!widgetWindows.has(task.id)) {
        createWidget(task.id, task)
      }
    }

    // Закрыть виджеты для задач, которые больше не в todo + пушить обновления
    for (const [taskId, win] of widgetWindows) {
      const stillTodo = todoTasks.find(t => String(t.id) === String(taskId))
      if (!stillTodo) {
        win.close()
        widgetWindows.delete(taskId)
      } else if (!win.webContents.isLoading()) {
        // B10: пушим актуальные данные в уже загруженный виджет
        win.webContents.send('task:update', stillTodo)
      }
    }
  } catch (e) {
    console.error('[widgets] poll error', e)
  }
}

// ─── Tray ───

// B2: меню строится асинхронно — чекбокс «Автозапуск» отражает реальное состояние
async function buildTrayMenu() {
  let autoEnabled = false
  if (autoLauncher) {
    try { autoEnabled = await autoLauncher.isEnabled() } catch {}
  }
  return Menu.buildFromTemplate([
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
      checked: autoEnabled,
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
}

async function createTray() {
  const iconPath = path.join(__dirname, 'build', 'icon-tray.png')
  let trayIcon = nativeImage.createFromPath(iconPath)
  if (trayIcon.isEmpty()) {
    trayIcon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon-16.png'))
  }
  tray = new Tray(trayIcon)
  tray.setToolTip('мяу — трекер бытовых задач')

  tray.setContextMenu(await buildTrayMenu())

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

app.whenReady().then(async () => {
  createWindow()
  await createTray()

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
