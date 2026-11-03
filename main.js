const { app, BrowserWindow, Tray, Menu, shell, nativeImage } = require('electron')
const path = require('path')
const AutoLaunch = require('auto-launch')

// URL веб-борды
const MEOW_URL = 'https://miew.ru'

let mainWindow = null
let tray = null
let isQuiting = false

// Автозапуск при старте Windows
const autoLauncher = new AutoLaunch({
  name: 'мяу',
  path: app.getPath('exe'),
})

autoLauncher.isEnabled().then((isEnabled) => {
  if (!isEnabled) autoLauncher.enable()
}).catch(console.error)

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 720,
    minWidth: 360,
    minHeight: 500,
    frame: false,           // без рамки окна
    show: false,            // не показывать сразу
    skipTaskbar: true,      // скрыть из панели задач (как AIMP)
    resizable: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  })

  mainWindow.loadURL(MEOW_URL)

  // Открыть ссылки в браузере
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url !== MEOW_URL) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  // При закрытии — скрыть, а не закрыть
  mainWindow.on('close', (event) => {
    if (!isQuiting) {
      event.preventDefault()
      mainWindow.hide()
    }
  })
}

function createTray() {
  const iconPath = path.join(__dirname, 'build', 'icon.png')
  const icon = nativeImage.createFromPath(iconPath)
  // Уменьшаем до 16x16 для tray
  const smallIcon = icon.resize({ width: 16, height: 16 })

  tray = new Tray(smallIcon)
  tray.setToolTip('мяу 💕')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '🌸 Показать',
      click: () => {
        if (mainWindow) {
          mainWindow.show()
          mainWindow.focus()
        }
      },
    },
    {
      label: '🐾 Скрыть',
      click: () => {
        if (mainWindow) mainWindow.hide()
      },
    },
    { type: 'separator' },
    {
      label: '🔄 Перезапустить',
      click: () => {
        if (mainWindow) mainWindow.reload()
      },
    },
    {
      label: '🚀 Автозапуск: ' + (autoLauncher.isEnabled ? 'вкл' : 'выкл'),
      click: () => {
        autoLauncher.isEnabled().then((enabled) => {
          if (enabled) {
            autoLauncher.disable()
          } else {
            autoLauncher.enable()
          }
        })
      },
    },
    { type: 'separator' },
    {
      label: '🚪 Выход',
      click: () => {
        isQuiting = true
        app.quit()
      },
    },
  ])

  tray.setContextMenu(contextMenu)

  // Клик — показать/скрыть
  tray.on('click', () => {
    if (!mainWindow) return
    if (mainWindow.isVisible()) {
      mainWindow.hide()
    } else {
      mainWindow.show()
      mainWindow.focus()
    }
  })

  // Двойной клик — всегда показать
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
})

// Не закрывать когда все окна закрыты (tray-режим)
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
