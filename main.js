const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain, safeStorage, dialog } = require('electron')
const path = require('path')
const fs = require('fs')

// API: без basic-auth в URL (fetch её игнорирует), через заголовок.
// Креды берутся так: env MEOW_BASIC_USER/MEOW_BASIC_PASS (dev) → config.json
// в userData (шифруется Electron safeStorage) → если ничего нет, при старте
// показывается окно первого входа. В коде кредов НЕТ (инцидент 2026-11-03).
const MEOW_API = process.env.MEOW_BASE_URL || 'https://miew.ru'

const ENV_USER = process.env.MEOW_BASIC_USER || null
const ENV_PASS = process.env.MEOW_BASIC_PASS || null

let storedUser = null // логин из config.json (userData)
let storedPass = null
let loginWindow = null // окно первого входа / смены пользователя
let pollTimer = null

const IS_DEV = process.argv.includes('--dev')

let mainWindow = null
let tray = null
let isQuiting = false
let widgetWindows = new Map() // taskId → BrowserWindow
let lastTasksCache = [] // последний опрос API (todo tasks) — отдаём виджетам по запросу
let updaterWindow = null // окно скачивания обновления
let updateAbort = null // AbortController активного скачивания

// Единственный экземпляр приложения: вторая копия просто фокусирует первую.
// Без лока два инстанса параллельно обновляются и дерут один exe файл
// (EBUSY при rename), плюс дублируются иконки в трее.
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
}
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
})

// Автозапуск — с защитой от ошибок (не крашим если не работает)
// ВАЖНО: для portable-сборки app.getPath('exe') — temp-копия; в реестр раньше
// попадал мёртвый temp-путь (автозапуск после перезагрузки молча не работал).
// Регистрируем путь из PORTABLE_EXECUTABLE_FILE и перепроставляем его на
// каждом старте portable, пока включён.
let autoLauncher = null
try {
  const AutoLaunch = require('auto-launch')
  autoLauncher = new AutoLaunch({ name: 'мяу', path: getUserExePath() })
  autoLauncher.isEnabled().then((isEnabled) => {
    if (!isEnabled || process.env.PORTABLE_EXECUTABLE_FILE) {
      autoLauncher.enable().catch(() => {})
    }
  }).catch(() => {})
} catch (e) {
  console.log('[auto-launch] не работает, пропускаем')
}

// ─── Креды: config.json в userData ───

function configPath() {
  return path.join(app.getPath('userData'), 'config.json')
}

// Загружает сохранённые креды (safeStorage-шифрованный json)
function loadStoredCreds() {
  storedUser = storedPass = null
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'))
    let creds = null
    if (raw.enc) {
      if (safeStorage.isEncryptionAvailable()) {
        creds = JSON.parse(safeStorage.decryptString(Buffer.from(raw.enc, 'base64')))
      }
    } else if (raw.user && raw.pass) {
      // фолбэк для систем без шифрования
      creds = raw
    }
    if (creds && creds.user && creds.pass) {
      storedUser = String(creds.user)
      storedPass = String(creds.pass)
    }
  } catch { /* нет конфига или битый — ок, спросим через окно входа */ }
}

function saveCreds(user, pass) {
  storedUser = user
  storedPass = pass
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const enc = safeStorage.encryptString(JSON.stringify({ user, pass }))
      fs.writeFileSync(configPath(), JSON.stringify({ enc: enc.toString('base64') }), 'utf8')
    } else {
      fs.writeFileSync(configPath(), JSON.stringify({ user, pass }), 'utf8')
    }
  } catch (e) {
    console.error('[config] не удалось сохранить креды', e)
  }
}

function clearStoredCreds() {
  storedUser = storedPass = null
  try { fs.unlinkSync(configPath()) } catch {}
}

// env переопределяет конфиг (для dev); иначе — сохранённые
function getAuth() {
  const user = ENV_USER || storedUser
  const pass = ENV_PASS || storedPass
  if (!user || !pass) return null
  return { user, pass }
}

function getAuthHeader() {
  const a = getAuth()
  return a ? 'Basic ' + Buffer.from(a.user + ':' + a.pass).toString('base64') : null
}

// 401 от API: креды не подходят — сбрасываем сохранённые и переспрашиваем
function handleAuthRejected() {
  if (!ENV_USER && !ENV_PASS) clearStoredCreds() // env-креды окном не починить
  requireLogin('Неверный логин или пароль 🥺')
}

// Универсальный помощник для запросов к API
async function api(pathname, options = {}) {
  const auth = getAuthHeader()
  if (!auth) throw new Error('нет сохранённых кредов — нужен вход')
  const r = await fetch(`${MEOW_API}${pathname}`, {
    ...options,
    headers: {
      Authorization: auth,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  })
  if (r.status === 401) handleAuthRejected()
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
      /* Отдельная titlebar-полоска поверх борды: свой фон + разделитель,
         не сливается с хедером miew.ru. Контент борды сдвигаем вниз на 32px,
         sticky-хедер сайта — тоже (иначе прилипнет к y=0 и уедет под titlebar). */
      body { padding-top: 32px !important; }
      header { top: 32px !important; }
      .meow-titlebar {
        position: fixed;
        top: 0; left: 0; right: 0;
        height: 32px;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        -webkit-app-region: drag;
        z-index: 99999;
        background: rgba(255, 245, 247, 0.95);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border-bottom: 1px solid rgba(255, 179, 217, 0.4);
        pointer-events: none;
      }
      .meow-titlebar button {
        -webkit-app-region: no-drag;
        pointer-events: auto;
        width: 40px;
        height: 32px;
        border: none;
        background: transparent;
        color: #8B5E83;
        font-size: 18px;
        font-family: system-ui, sans-serif;
        cursor: pointer;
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

// ─── Окно первого входа / смены пользователя ───

// Показывает окно входа. error — сообщение (например, «неверные креды»)
function requireLogin(error) {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show()
    loginWindow.focus()
    return
  }
  loginWindow = new BrowserWindow({
    width: 360,
    height: 500,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#FFF5F7',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'login', 'preload.js'),
    },
  })
  loginWindow.loadFile(path.join(__dirname, 'login', 'index.html'), {
    query: {
      user: storedUser || '',
      error: error || '',
    },
  })
  loginWindow.once('ready-to-show', () => loginWindow.show())
  loginWindow.on('closed', () => { loginWindow = null })
}

ipcMain.handle('login:submit', async (_event, user, pass) => {
  user = String(user || '').trim()
  pass = String(pass || '')
  if (!user || !pass) return { ok: false, error: 'заполни оба поля 🌸' }
  saveCreds(user, pass)
  const w = loginWindow
  loginWindow = null
  if (w) w.close()
  onLoginSuccess()
  return { ok: true }
})

// Креды приняли/сменили: пересоздаём борду и виджеты с новой авторизацией
function onLoginSuccess() {
  resourceCache.clear() // картинки могут отличаться под другим пользователем
  for (const [, w] of [...widgetWindows]) w.close()
  widgetWindows.clear()
  if (mainWindow) {
    mainWindow.destroy()
    mainWindow = null
  }
  startApp()
}

// B10: виджет запрашивает свой таск из кэша при старте (не делает свой HTTP-запрос)
ipcMain.handle('get-task', async (_event, taskId) => {
  if (!taskId) return null
  return lastTasksCache.find(t => String(t.id) === String(taskId)) || null
})

// ─── Картинки с сервера (стикеры персонажей) за basic-auth ───
// <img> в рендерере не умеет слать Authorization (nginx отдаёт 401), поэтому
// main скачивает картинку сам и отдаёт как data-URL. Рендерер просит по
// относительному пути ('/shadow.png'), MEOW_API подставляет main.
const resourceCache = new Map() // '/path.png' → data-url
ipcMain.handle('get-resource', async (_event, pathname) => {
  pathname = String(pathname || '')
  // только путь на нашем сервере: без протоколов/хостов — не SSRF-прокси
  if (!pathname.startsWith('/') || pathname.includes('..') || pathname.includes('://')) return null
  const cached = resourceCache.get(pathname)
  if (cached !== undefined) return cached
  const auth = getAuthHeader()
  if (!auth) return null
  try {
    const r = await fetch(`${MEOW_API}${pathname}`, { headers: { Authorization: auth } })
    if (!r.ok) return null
    const mime = (r.headers.get('content-type') || 'image/png').split(';')[0]
    const dataUrl = `data:${mime};base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`
    resourceCache.set(pathname, dataUrl)
    return dataUrl
  } catch (e) {
    console.error('[get-resource]', pathname, e)
    return null
  }
})

// ─── Автообновление: desk.miew.ru/download/ ───
// CI выкладывает exe + version.json на сервер. Приложение сравнивает версии
// и умеет само скачать и заменить запущенный exe (Windows разрешает
// переименование работающего файла). GitHub-токен в exe не нужен — качаем
// со своего сервера под тем же basic-auth.

// Настоящий exe пользователя. Portable-сборка electron-builder при каждом
// запуске распаковывается в %TEMP% и работает копией оттуда (app.getPath('exe')
// указывает именно на неё). electron-builder кладёт путь к настоящему файлу
// в env PORTABLE_EXECUTABLE_FILE — обновлять надо его. Fallback — для
// обычной (не portable) сборки.
function getUserExePath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe')
}

// '1.2.1' новее '1.10.0' — сравниваем численно по компонентам, не строками
function isNewerVersion(remote, local) {
  const p = (v) => String(v).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  const [rmaj, rmin, rpat] = p(remote)
  const [lmaj, lmin, lpat] = p(local)
  if (rmaj !== lmaj) return rmaj > lmaj
  if (rmin !== lmin) return rmin > lmin
  return rpat > lpat
}

// silent=true (старт приложения): спрашиваем, только если есть новая версия.
// silent=false (из меню трея): отвечаем в любом случае.
async function checkForUpdates({ silent = false } = {}) {
  if (!app.isPackaged) {
    if (!silent) {
      dialog.showMessageBox({ type: 'info', title: 'мяу — обновление', message: 'В dev-режиме автообновление недоступно 🌸' })
    }
    return
  }
  let info
  try {
    const r = await api('/download/version.json')
    if (!r.ok) throw new Error('сервер ответил HTTP ' + r.status)
    info = await r.json()
  } catch (e) {
    if (!silent) {
      dialog.showMessageBox({ type: 'warning', title: 'мяу — обновление', message: 'Не удалось проверить обновления 😿', detail: String((e && e.message) || e) })
    }
    return
  }
  const local = app.getVersion()
  const remote = String(info.version || '')
  if (!remote || !isNewerVersion(remote, local)) {
    if (!silent) {
      dialog.showMessageBox({ type: 'info', title: 'мяу — обновление', message: `У тебя самая свежая версия 💕 (v${local})` })
    }
    return
  }
  const choice = await dialog.showMessageBox({
    type: 'info',
    title: 'мяу — обновление',
    message: `Доступна новая версия: v${remote} (у тебя v${local})`,
    detail: 'Обновить сейчас? Займёт пару минут, приложение перезапустится само.',
    buttons: ['Обновить 💕', 'Позже'],
    defaultId: 0,
    cancelId: 1,
  })
  if (choice.response === 0) runUpdate(info)
}

// ─── Внешний PowerShell-обновитель ───
// Если rename running exe не выходит даже после 78с ретраев (антивирус держит
// файл) — пишем .ps1 в userData, spawn powershell.exe -File .ps1 detached,
// exit app. PowerShell: ждёт пока процесс приложения завершится (Get-Process
// -Id), потом Copy-Item temp → exe с ретраями (30 × 2с = ~минуту), стартует
// новый exe, удаляет temp. Файл в момент копирования никем не занят.
//
// PowerShell вместо .bat (v1.8.1): cmd.exe copy + chcp 65001 ненадёжно работает
// с кириллицей в путях (userData содержит «мяу»), PowerShell handle'ит UTF-8
// нативно через -LiteralPath. Плюс windowsHide:true — окно не появляется.
function writeUpdaterPowerShell(tmpPath, exePath, logPath) {
  const psPath = path.join(app.getPath('userData'), 'meow-updater.ps1')
  const pid = process.pid
  // Одинарные кавычки для PowerShell literal strings, внутренние ' → ''
  const q = (s) => "'" + s.replace(/'/g, "''") + "'"
  const script = `# meow-updater — ждет выхода приложения, копирует temp -> exe, перезапускает
$ErrorActionPreference = 'Stop'
$pid_to_wait = ${pid}
$tmpPath = ${q(tmpPath)}
$exePath = ${q(exePath)}
$logPath = ${q(logPath)}

Start-Sleep -Seconds 2

# Ждём пока приложение выйдет
while (Get-Process -Id $pid_to_wait -ErrorAction SilentlyContinue) {
  Start-Sleep -Seconds 1
}

# Retry copy (30 x 2с = ~минуту максимум)
$retries = 0
$copied = $false
while ($retries -lt 30 -and -not $copied) {
  try {
    Copy-Item -LiteralPath $tmpPath -Destination $exePath -Force
    $copied = $true
  } catch {
    $retries++
    Start-Sleep -Seconds 2
  }
}

if (-not $copied) {
  "update failed at $(Get-Date)" | Out-File -FilePath $logPath -Append -Encoding UTF8
  exit 1
}

# Чистим temp, стартуем новый exe
Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
Start-Process -FilePath $exePath
`
  // BOM для PowerShell 5.1 — иначе может интерпретировать как ANSI
  fs.writeFileSync(psPath, '\ufeff' + script, 'utf8')
  return psPath
}

// Скачивает exe с прогресс-баром и подменяет запущенный файл.
async function runUpdate(info) {
  updateAbort = new AbortController()
  const local = app.getVersion()

  updaterWindow = new BrowserWindow({
    width: 400,
    height: 330,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#FFF5F7',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'updater', 'preload.js'),
    },
  })
  updaterWindow.loadFile(path.join(__dirname, 'updater', 'index.html'), {
    query: { from: local, to: String(info.version || '?') },
  })
  updaterWindow.once('ready-to-show', () => updaterWindow.show())
  updaterWindow.on('closed', () => {
    updaterWindow = null
    updateAbort?.abort() // закрыли окно — cancels скачивание
  })

  const send = (data) => {
    if (updaterWindow && !updaterWindow.isDestroyed()) {
      updaterWindow.webContents.send('update:progress', data)
    }
  }

  let tmpPath = null
  try {
    const auth = getAuthHeader()
    const r = await fetch(`${MEOW_API}/download/${encodeURIComponent(info.exe)}`, {
      headers: auth ? { Authorization: auth } : {},
      signal: updateAbort.signal,
    })
    if (!r.ok) throw new Error('сервер ответил HTTP ' + r.status)
    const total = Number(r.headers.get('content-length')) || 0

    tmpPath = path.join(app.getPath('userData'), 'meow-update.exe')
    const out = fs.createWriteStream(tmpPath)
    let received = 0
    const { Readable } = require('stream')
    for await (const chunk of Readable.fromWeb(r.body)) {
      received += chunk.length
      out.write(chunk)
      send({ stage: 'download', received, total })
    }
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())))

    send({ stage: 'install' })
    // Windows разрешает переименовать работающий exe — классический трюк
    // portable-обновления. ВАЖНО: у portable-сборки app.getPath('exe') — это
    // распакованная копия в %TEMP%! Настоящий файл пользователя — в env-переменной
    // от electron-builder (PORTABLE_EXECUTABLE_FILE). Меняем именно его.
    const exePath = getUserExePath()
    const oldPath = exePath + '.old'
    try { fs.unlinkSync(oldPath) } catch {}

    // rename может занять чужой процесс (антивирус сканирует свежескачанный
    // файл ~минуту, индексатор поиска, вторая копия) — Windows отдаёт EBUSY/EPERM.
    // renameWithRetry крутит ~78 секунд с экспоненциальным backoff'ом;
    // onProgress пушит в окно «попытка N из M», чтобы пользователь видел,
    // что процесс жив, а не завис.
    const onRetryProgress = ({ attempt, max }) => {
      send({ stage: 'install', retry: { attempt, max } })
    }
    await renameWithRetry(exePath, oldPath, 'подменить рабочий exe', onRetryProgress)

    try {
      try {
        await renameWithRetry(tmpPath, exePath, 'установить скачанный exe', onRetryProgress)
      } catch {
        fs.copyFileSync(tmpPath, exePath) // а если нет — копируем
      }
    } catch (e) {
      fs.renameSync(oldPath, exePath) // откат: старая версия остаётся рабочей
      throw e
    }

    send({ stage: 'done' })
    // Перезапуск: стартуем НАСТОЯЩИЙ exe отдельным процессом. Копия в %TEMP%
    // (из которой мы работаем) будет удалена обёрткой portable сразу после
    // нашего выхода — app.relaunch() поднял бы призрака. spawn detached
    // работает и для portable, и для обычной сборки.
    const { spawn } = require('child_process')
    setTimeout(() => {
      isQuiting = true
      try {
        spawn(exePath, [], { detached: true, stdio: 'ignore' }).unref()
      } catch (e) {
        console.error('[updater] не удалось перезапустить приложение', e)
      }
      app.exit(0)
    }, 900)
  } catch (e) {
    console.error('[updater]', e)
    const isLockErr = e && (e.code === 'EBUSY' || e.code === 'EPERM')

    if (isLockErr && tmpPath) {
      // Rename не вышел — антивирус держит файл даже после 78с ретраев.
      // Запускаем внешний .bat-обновитель: он подождёт пока приложение выйдет,
      // потом скопирует temp → exe (с ретраями) и стартует новый exe.
      // Файл в этот момент никто не держит — антивирусу нечего блокировать.
      try {
        const exePath = getUserExePath()
        const logPath = path.join(app.getPath('userData'), 'updater.log')
        const psPath = writeUpdaterPowerShell(tmpPath, exePath, logPath)
        const { spawn } = require('child_process')
        spawn('powershell.exe', [
          '-ExecutionPolicy', 'Bypass',
          '-NoProfile',
          '-File', psPath,
        ], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        }).unref()
        if (updaterWindow && !updaterWindow.isDestroyed()) {
          updaterWindow.webContents.send('update:error',
            'не получилось сразу — файл занят антивирусом. ' +
            'Закрываю приложение, обновлюсь снаружи и перезапущусь через ~10 секунд.'
          )
        }
        // Даём 3 секунды чтобы сообщение отобразилось, потом выходим —
        // PowerShell-скрипт подхватит.
        setTimeout(() => {
          isQuiting = true
          app.exit(0)
        }, 3000)
        return
      } catch (spawnErr) {
        console.error('[updater] powershell spawn failed:', spawnErr)
        // Fallback к pending update
      }

      // Fallback: pending update (применим при следующем старте)
      try {
        savePendingUpdate(tmpPath, info)
        if (updaterWindow && !updaterWindow.isDestroyed()) {
          updaterWindow.webContents.send('update:error',
            'не получилось сразу — файл занят антивирусом. ' +
            'Обновление отложено: закрой приложение (трей → Выход) и запусти заново.'
          )
        }
        return
      } catch (saveErr) {
        console.error('[updater] failed to save pending update:', saveErr)
      }
    }

    if (tmpPath) { try { fs.unlinkSync(tmpPath) } catch {} }
    if (updaterWindow && !updaterWindow.isDestroyed()) {
      updaterWindow.webContents.send('update:error', String((e && e.message) || e))
    }
  }
}

ipcMain.on('update:cancel', () => {
  updateAbort?.abort()
  if (updaterWindow) updaterWindow.close()
})

// ─── Отложенное обновление ───
// Если rename exe не вышел из-за антивируса — сохраняем инфо о скачанном temp-файле
// в userData/pending-update.json. При следующем старте приложения пробуем применить:
// на старте файлы обычно не залочены (антивирус уже отсканировал ранее), и rename
// проходит без проблем. Если и на старте не вышло — оставляем pending до следующего
// раза (пользователь может перезагрузить комп).

const PENDING_UPDATE_FILE = 'pending-update.json'

function getPendingUpdatePath() {
  return path.join(app.getPath('userData'), PENDING_UPDATE_FILE)
}

function savePendingUpdate(tmpPath, info) {
  const data = {
    tmpPath,
    version: String(info.version || '?'),
    exe: info.exe,
    fromVersion: app.getVersion(),
    savedAt: new Date().toISOString(),
  }
  fs.writeFileSync(getPendingUpdatePath(), JSON.stringify(data, null, 2))
}

function readPendingUpdate() {
  try {
    return JSON.parse(fs.readFileSync(getPendingUpdatePath(), 'utf-8'))
  } catch {
    return null
  }
}

function clearPendingUpdate() {
  try { fs.unlinkSync(getPendingUpdatePath()) } catch {}
}

// При старте: если есть отложенное обновление — пробуем применить.
// Возвращает true если применилось (и приложение сейчас перезапустится с новым exe).
async function applyPendingUpdate() {
  if (!app.isPackaged) return false // в dev не делаем
  const pending = readPendingUpdate()
  if (!pending) return false

  // Уже на целевой версии — pending применён как-то иначе, чистим
  if (pending.version && app.getVersion() === pending.version) {
    clearPendingUpdate()
    if (pending.tmpPath) { try { fs.unlinkSync(pending.tmpPath) } catch {} }
    return false
  }

  if (!pending.tmpPath || !fs.existsSync(pending.tmpPath)) {
    clearPendingUpdate()
    return false
  }

  const exePath = getUserExePath()
  const oldPath = exePath + '.old'
  try { fs.unlinkSync(oldPath) } catch {}

  console.log('[updater] applying pending update to', pending.version)
  try {
    // Короткие ретраи — на старте файлы обычно свободны (антивирус уже отсканировал).
    const delays = [500, 1000, 2000, 4000]
    let lastErr = null
    for (let i = 0; i <= delays.length; i++) {
      try {
        fs.renameSync(exePath, oldPath)
        lastErr = null
        break
      } catch (e) {
        lastErr = e
        const code = String((e && e.code) || '')
        if (code !== 'EBUSY' && code !== 'EPERM') break // не временная ошибка
        if (i < delays.length) await new Promise((res) => setTimeout(res, delays[i]))
      }
    }
    if (lastErr) throw lastErr

    try {
      fs.renameSync(pending.tmpPath, exePath)
    } catch {
      fs.copyFileSync(pending.tmpPath, exePath)
    }

    clearPendingUpdate()
    try { fs.unlinkSync(pending.tmpPath) } catch {}

    // Перезапуск с новым exe
    const { spawn } = require('child_process')
    spawn(exePath, [], { detached: true, stdio: 'ignore' }).unref()
    isQuiting = true
    app.exit(0)
    return true
  } catch (e) {
    console.error('[updater] pending update failed, will retry next launch:', e)
    // Не удаляем pending — попробуем на следующем старте
    return false
  }
}

// rename с ретраями: EBUSY/EPERM от Windows — почти всегда временное
// чужая блокировка (антивирус, индексатор, «умная» лента Explorer).
// Экспоненциальный backoff: первые попытки частые (короткая блокировка),
// потом длиннее — антивирус может сканировать свежескачанный exe 10-30 секунд.
// Суммарно ~78 секунд — переживает типичный scan. onProgress (если есть) дёргается
// перед каждой задержкой, чтобы верхний слой показал «попытка N из M».
async function renameWithRetry(src, dst, what, onProgress) {
  const delays = [500, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000, 15000]
  let lastErr = null
  for (let i = 0; i <= delays.length; i++) {
    try {
      fs.renameSync(src, dst)
      return
    } catch (e) {
      lastErr = e
      const code = String((e && e.code) || '')
      // Ретраим только EBUSY/EPERM. ENOENT и прочее — повторять бессмысленно.
      if (code !== 'EBUSY' && code !== 'EPERM') break
      if (i === delays.length) break // последняя попытка была — дальше не ждём
      if (onProgress) onProgress({ attempt: i + 1, max: delays.length + 1, waitMs: delays[i] })
      await new Promise((res) => setTimeout(res, delays[i]))
    }
  }
  const code = String((lastErr && lastErr.code) || '')
  const err = new Error(
    (code === 'EBUSY' || code === 'EPERM')
      ? 'не удалось ' + what + ': файл слишком долго занят другим процессом ' +
        '(антивирус ~минуту проверял и не отпустил). Закрой другие копии ' +
        'приложения / добавь папку мяу в исключения антивируса и попробуй ещё раз'
      : 'не удалось ' + what + ': ' + String((lastErr && lastErr.message) || lastErr)
  )
  err.code = code
  throw err
}

// хвост от прошлого обновления: exe.old рядом — прибираем на старте
function cleanupOldExe() {
  if (!app.isPackaged) return
  try { fs.unlinkSync(getUserExePath() + '.old') } catch {}
}

// ─── Виджеты на рабочий стол ───

function createWidget(taskId, initialTask) {
  if (widgetWindows.has(taskId)) return // уже открыт

  // B5: позиция со сдвигом, чтобы виджеты не стакались в одной точке
  const offset = (widgetWindows.size % 8) * 40
  const widget = new BrowserWindow({
    width: 530,
    height: 500,
    minWidth: 350,
    minHeight: 420,
    x: 120 + offset,
    y: 120 + offset,
    frame: false,
    transparent: true,
    resizable: true,
    // не alwaysOnTop: виджеты живут на рабочем столе, а не поверх всех окон
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    // v2.2.1: минимизация запрещена — иначе виджет сворачивается и его
    // нельзя вернуть (нет в таскбаре из-за skipTaskbar). Пользователь
    // мог случайно свернуть через системное меню ПКМ по заголовку.
    minimizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true, // B15
      preload: path.join(__dirname, 'widget', 'preload.js'),
    },
  })

  // v2.2.1: подстраховка — если минимизацию всё же вызвали (Alt+Space → Minimize),
  // сразу разворачиваем обратно. Иначе виджет пропадает без возможности вернуть.
  widget.on('minimize', () => {
    widget.restore()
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

  // v2.2.3: контекстное меню через main process, не через рендерер.
  // -webkit-app-region: drag перехватывает ПКМ на уровне браузера —
  // рендерер не успевает вызвать preventDefault(). webContents.on('context-menu')
  // срабатывает в main, независимо от drag-зон.
  widget.webContents.on('context-menu', (event, params) => {
    event.preventDefault()
    const menu = Menu.buildFromTemplate([
      {
        label: '✓ Выполнено',
        click: () => {
          // Полная логика: PATCH /api/tasks/:id {status:'done'} + pollWidgets
          completeTaskFromWidget(taskId, widget)
        },
      },
      {
        label: '⏰ Отложить на 30 мин',
        click: () => {
          postponeTaskFromWidget(taskId, widget)
        },
      },
      { type: 'separator' },
      {
        label: '🚪 Убрать со стола',
        click: () => {
          widget.close()
        },
      },
    ])
    menu.popup({ window: widget, x: params.x, y: params.y })
  })

  widgetWindows.set(taskId, widget)
}

// v2.2.3: хелперы для контекстного меню из main process.
// Дублируют логику IPC complete-task / postpone-task, но вызываются
// напрямую из menu.popup.
async function completeTaskFromWidget(taskId, widget) {
  try {
    const r = await api(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'done' }),
    })
    if (r.ok) {
      pollWidgets() // сразу закроет виджет — задача больше не todo
    } else {
      widget.webContents.send('widget:toast', 'не получилось отметить выполненным 😿')
    }
  } catch (e) {
    widget.webContents.send('widget:toast', 'не получилось отметить выполненным 😿')
  }
}

async function postponeTaskFromWidget(taskId, widget) {
  try {
    const dueAt = new Date(Date.now() + 30 * 60 * 1000).toISOString()
    const r = await api(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dueAt }),
    })
    if (r.ok) {
      pollWidgets() // пушит свежий dueAt в виджет через task:update
    } else {
      widget.webContents.send('widget:toast', 'не получилось отложить 😿')
    }
  } catch (e) {
    widget.webContents.send('widget:toast', 'не получилось отложить 😿')
  }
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

// Кнопка обновления в углу виджета — триггерит свежий опрос API,
// после которого pollWidgets сам пушит task:update во все виджеты.
ipcMain.on('widget:refresh', () => {
  pollWidgets()
})

// v2.2.0: кнопка-булавка — toggle alwaysOnTop для виджета.
// Виджет, из которого пришёл запрос, ищется по event.sender в widgetWindows.
// Возвращает { pinned: boolean } — новое состояние.
ipcMain.handle('widget:toggle-pin', (event) => {
  for (const [taskId, widget] of widgetWindows.entries()) {
    if (widget.webContents === event.sender) {
      const current = widget.isAlwaysOnTop()
      const next = !current
      // 'screen-saver' — высокий уровень, поверх почти всего (кроме меню Пуск).
      // Альтернативы: 'normal' (по умолчанию), 'floating', 'torn-off-menu',
      // 'modal-panel', 'pop-up-menu'. 'screen-saver' самый верхний.
      widget.setAlwaysOnTop(next, 'screen-saver')
      console.log(`[widget ${taskId}] alwaysOnTop: ${current} → ${next}`)
      return { pinned: next }
    }
  }
  console.warn('widget:toggle-pin: виджет не найден в widgetWindows')
  return { pinned: false }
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
// v2.2.1: узнать текущего пользователя из главного окна (борды).
// На борде me хранится в localStorage через zustand persist (ключ 'meow-store'),
// формат: {"state":{"me":"kitty","tab":"tasks"},"version":0}.
// Возвращает 'kitty' | 'polechka' | 'both' | null.
let cachedCurrentUser = null
async function getCurrentUser() {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  try {
    const raw = await mainWindow.webContents.executeJavaScript(
      "localStorage.getItem('meow-store')",
      true
    )
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const me = parsed?.state?.me
    if (me === 'kitty' || me === 'polechka' || me === 'both') {
      cachedCurrentUser = me
      return me
    }
  } catch (e) {
    console.error('[user] getCurrentUser error', e)
  }
  return cachedCurrentUser
}

async function pollWidgets() {
  if (!getAuthHeader()) return // ещё не залогинились — не дёргаем API зря
  try {
    const me = await getCurrentUser()
    const r = await api('/api/tasks?category=household')
    const j = await r.json()
    // v2.2.1: фильтруем задачи по текущему пользователю.
    // Виджет открывается только для 'моих' задач: где я исполнитель или создатель.
    // Если me === 'both' (Общая) — показываем все household задачи.
    // Если me === null (не удалось определить) — fallback: показываем все.
    const todoTasks = (j.tasks || [])
      .filter(t => t.status === 'todo')
      .filter(t => {
        if (!me || me === 'both') return true
        return t.assignedTo === me || t.createdBy === me
      })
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
      label: 'Показать виджеты',
      click: () => {
        // Принудительно открыть виджеты для всех todo-задач из кэша.
        // Если виджет уже открыт — показать его (вдруг был свёрнут/скрыт).
        // Если закрыт пользователем через «Убрать со стола» — откроется заново.
        for (const task of lastTasksCache) {
          const existing = widgetWindows.get(task.id)
          if (existing && !existing.isDestroyed()) {
            if (!existing.isVisible()) existing.show()
            existing.focus()
          } else {
            widgetWindows.delete(task.id)
            createWidget(task.id, task)
          }
        }
        // Если кэш пуст — попробуем сначала опросить API
        if (lastTasksCache.length === 0) {
          pollWidgets()
        }
      },
    },
    {
      label: 'Обновить виджеты',
      click: () => pollWidgets(),
    },
    {
      label: 'Проверить обновления',
      click: () => checkForUpdates({}),
    },
    {
      label: 'Сменить пользователя',
      click: () => requireLogin(),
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

async function startApp() {
  if (!tray) await createTray()
  if (!mainWindow) createWindow()
  cleanupOldExe()
  pollWidgets()
  if (!pollTimer) pollTimer = setInterval(pollWidgets, 30000)
  // через несколько секунд после старта молча глянем, нет ли новой версии
  setTimeout(() => checkForUpdates({ silent: true }), 8000)
}

app.whenReady().then(async () => {
  // Сначала пробуем применить отложенное обновление (если прошлый rename не вышел
  // из-за антивируса — файл сохранён в userData/meow-update.exe, инфо в pending-update.json)
  if (await applyPendingUpdate()) return // выходим, запущен новый exe

  loadStoredCreds()
  if (getAuth()) {
    await startApp()
  } else {
    requireLogin() // первый запуск: спросим креды, борду откроем после входа
  }
})

// nginx basic-auth при загрузке miew.ru: подставляем сохранённые креды,
// чтобы борда открывалась без системного диалога пароля
app.on('login', (event, _webContents, _details, _authInfo, callback) => {
  const a = getAuth()
  if (a) {
    event.preventDefault()
    callback(a.user, a.pass)
  }
})

app.on('window-all-closed', (event) => {
  if (!tray) { // трея ещё нет (не залогинились) — закрываем приложение целиком
    app.quit()
    return
  }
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
