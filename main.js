const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain, safeStorage, dialog, screen, session } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')          // sha256 сверки скачанного exe (если сервер отдаёт)
const { spawn } = require('child_process')   // внешний ps1-обновитель
const cleanup = require('./cleanup')

// Windows склеивает окна/трей по AppUserModelID. Portable exe каждый запуск
// живёт в новой папке %TEMP% — без стабильного ID в «выборе значков панели
// задач» копится пачка «мяу.exe». Задаём ID сразу, до app.ready.
app.setName('мяу')
if (process.platform === 'win32') {
  app.setAppUserModelId(cleanup.APP_ID)
}

// API: без basic-auth в URL (fetch её игнорирует), через заголовок.
// Креды берутся так: env MEOW_BASIC_USER/MEOW_BASIC_PASS (dev) → config.json
// в userData (шифруется Electron safeStorage) → если ничего нет, при старте
// показывается окно первого входа. В коде кредов НЕТ (инцидент 2026-11-03).
const MEOW_API = process.env.MEOW_BASE_URL || 'https://miew.ru'

// Скачиваемый/рабочий файл всегда meow.exe — без номера версии в имени.
// Версия живёт внутри (package.json / «Проверить обновления»). Кириллица
// мяу.exe в пути ломала апдейтер, поэтому имя ASCII.
const STABLE_EXE_NAME = 'meow.exe'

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
  // v2.3.1: при повторном запуске (клик по иконке в панели задач когда
  // приложение уже работает) — показываем главное окно + все активные виджеты.
  showApp()
})

// v2.3.1: macOS dock click — тоже показать всё приложение.
app.on('activate', () => showApp())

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

function stampWindowsIdentity(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return
  try {
    const exe = getUserExePath()
    win.setAppDetails({
      appId: cleanup.APP_ID,
      appIconPath: exe,
      appIconIndex: 0,
      relaunchCommand: `"${exe}"`,
      relaunchDisplayName: 'мяу',
    })
  } catch (e) {
    console.error('[appid]', e)
  }
}

// Windows ищет отображаемое имя по AppUserModelID в ярлыке Пуска.
// Без .lnk с id ru.miew.meow после сброса кэша значков пишет «Electron»
// (так подписан распакованный electron.exe, rcedit выключен).
function ensureAppShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return
  try {
    const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    fs.mkdirSync(programs, { recursive: true })
    const lnk = path.join(programs, 'мяу.lnk')
    const target = getUserExePath()
    const opts = {
      target,
      cwd: path.dirname(target),
      description: 'мяу — трекер бытовых задач',
      appUserModelId: cleanup.APP_ID,
      icon: target,
      iconIndex: 0,
    }
    const op = fs.existsSync(lnk) ? 'replace' : 'create'
    if (!shell.writeShortcutLink(lnk, op, opts)) {
      console.error('[shortcut] writeShortcutLink вернул false')
    }
  } catch (e) {
    console.error('[shortcut]', e)
  }
}

// loadFile({ query }) на file:// с кириллицей/новым %TEMP% после перезагрузки
// иногда отдаёт HTML как text/plain — вместо виджета виден исходный код.
function loadHtml(win, filePath, initPayload) {
  win.loadFile(filePath)
  if (!initPayload) return
  win.webContents.once('did-finish-load', () => {
    if (!win.isDestroyed()) win.webContents.send('page:init', initPayload)
  })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 720,
    minWidth: 360,
    minHeight: 500,
    frame: false,
    titleBarStyle: 'hidden',
    title: 'мяу',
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

  stampWindowsIdentity(mainWindow)
  // Борда — SPA с хэшированными бандлами; HTTP-кэш Electron часто держит
  // старый JS после деплоя miew.ru → «на сайте уже ок, в десктопе обрезано».
  // Чистим кэш сессии перед каждой загрузкой окна.
  const boardSession = mainWindow.webContents.session || session.defaultSession
  boardSession
    .clearCache()
    .catch((e) => console.warn('[main] clearCache', e))
    .finally(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(MEOW_API)
    })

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

    // v2.5.0: кнопку «показать виджет» больше НЕ инжектим в карточки борды.
    // Пять коммитов прошлых правок таскали absolute-иконку по углам — она
    // наезжала на стикер, заголовок и Flame, а MutationObserver на весь body
    // дёргался на каждый ререндер. Кнопка теперь нативная: рендерится в
    // meow-app (task-card.tsx) в потоке нижнего ряда карточки и видна только
    // внутри десктопа (window.win от preload). Отсюда остаётся только
    // IPC-канал 'board:show-widget' + preload showWidget().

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
  stampWindowsIdentity(loginWindow)
  loadHtml(loginWindow, path.join(__dirname, 'login', 'index.html'), {
    user: storedUser || '',
    error: error || '',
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
// и скачивает обновление в userData. GitHub-токен в exe не нужен — качаем
// со своего сервера под тем же basic-auth.
//
// КАК ПОДМЕНЯЕТСЯ EXE. Раньше пробовали переименовать работающий exe прямо
// изнутри процесса — в portable это НЕВОЗМОЖНО: пользовательский exe открыт
// обёрткой NSIS (electron-builder portable target), стаб читает свои
// data blocks через хэндл БЕЗ FILE_SHARE_DELETE и держит его всю жизнь
// приложения. Образ процесса Windows открывает с FILE_SHARE_DELETE (rename
// живого exe в норме легален), но хэндл обёртки снимает DELETE-доступ
//→_rename даёт EBUSY/EPERM ВСЕГДА, а не «минуту» — отсюда вечные
// «не удалось подменить рабочий exe» у части пользователей (стер. v1.4.1).
// Активная image-секция обёртки заодно запрещает и запись поверх файла.
// Поэтому exe трогает ТОЛЬКО внешний PowerShell-обновитель: он стартует
// detached, ждёт выхода electron-процесса И обёртки-родителя, дожидается
// фактического освобождения файла (exclusive open), копирует, стартует
// новый exe и прибирает temp.

// Настоящий exe пользователя. Portable-сборка electron-builder при каждом
// запуске распаковывается в %TEMP% и работает копией оттуда (app.getPath('exe')
// указывает именно на неё). electron-builder кладёт путь к настоящему файлу
// в env PORTABLE_EXECUTABLE_FILE — обновлять надо его. Fallback — для
// обычной (не portable) сборки.
function getUserExePath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe')
}

function getStableExePath() {
  return path.join(path.dirname(getUserExePath()), STABLE_EXE_NAME)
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
    detail: 'Обновить сейчас? Займёт пару минут, приложение закроется и откроется само. Если не открылось — просто запусти тот же файл ещё раз (он уже новый).',
    buttons: ['Обновить 💕', 'Позже'],
    defaultId: 0,
    cancelId: 1,
  })
  if (choice.response === 0) runUpdate(info)
}

// ─── Пути служебных файлов апдейтера (userData) ───
const UPDATE_FILE = () => path.join(app.getPath('userData'), 'meow-update.exe')     // готовый скачанный exe
const UPDATE_PART = () => UPDATE_FILE() + '.part'                                   // недокачанный обрывок
const UPDATER_LOG = () => path.join(app.getPath('userData'), 'updater.log')
const UPDATER_PS1 = () => path.join(app.getPath('userData'), 'meow-updater.ps1')

function isPortable() { return !!process.env.PORTABLE_EXECUTABLE_FILE }

// pid portable-обёртки (NSIS-стаба) — это наш родительский процесс. Если env
// нет (не portable) или ppid мусорный — 0: скрипт тогда положится на
// независимую проверку «файл реально свободен».
function wrapperPid() {
  const p = Number(process.ppid) || 0
  return isPortable() && p > 1 && p !== process.pid ? p : 0
}

// ─── Внешний PowerShell-обновитель ───
// Пишет meow-updater.ps1 в userData и стартует его detached. Скрипт:
// 1) берёт именованный мьютекс — второй параллельный обновитель (пользователь
//    перезапустил приложение, пока первый ещё копирует) молча уходит;
// 2) ждёт исчезновения electron-pid и обёртки-родителя (обёртка живёт дольше:
//    после electron она чистит temp и только потом отпускает exe);
// 3) дожидается фактического освобождения файла — exclusive open (ReadWrite
//    без шаринга) в ретрай-цикле: единственный надёжный критерий «можно
//    подменять», ловит и антивирус, и обёртку, и индексатор; не дождались —
//    стартуем старую версию и выходим, НИЧЕГО не подменяя;
// 4) копирует meow-update.exe в $Dst.new С РЕТРАЯМИ (10×2с: свежескачанный
//    файл может недолго придерживать антивирус), сверяет размер с исходником;
// 5) если meow.exe уже есть — [File]::Replace(.new → meow.exe, бэкап .old);
//    если нет (миграция со старого meow-desktop-x.y.z.exe) — просто Move-Item;
// 6) стартует meow.exe (LiteralPath → ShellExecute → cmd start); если новое
//    не встало — поднимает старый файл, чтобы стол не остался пустым;
// 7) v2.5.2: всё тело после мьютекса — в глобальном try/catch: непредвиденный
//    throw (Replace/Move сорвались, антивирус держит файлы) раньше убивал
//    скрипт молча («скачано, но не открывается и ничего не происходит») —
//    теперь catch стартует лучший доступный exe и пишет FATAL в лог.
//    Failure-старты — через Start-Any (первый живой из списка; раньше пара
//    Start-Exe подряд могла поднять сразу два приложения).
// Скрипт НАМЕРЕННО ASCII-only: PowerShell 5.1 читает файл без BOM как ANSI,
// кириллические пути (userData содержит «мяу») передаём ПАРАМЕТРАМИ —
// командная строка Windows всегда Unicode. Wichtig: в теле никакого
// $ErrorActionPreference = 'SilentlyContinue' — Copy-Item в try/catch должен
// ловить ошибки как terminating (-ErrorAction Stop по умолчанию), иначе
// подмена молча «успевает» и убивает скачанный файл.
// ВАЖНО: путь к мьютексу Global\\ при экранировании в JS-строке → один \.
function writeExternalUpdater() {
  const script = [
    'param([int]$MainPid = 0, [int]$WrapPid = 0, [string]$Src, [string]$Dst, [string]$Log, [string]$Old)',
    "$ErrorActionPreference = 'Stop'",
    "function Log($m) { try { Add-Content -LiteralPath $Log -Value ((Get-Date).ToString('s') + ' ' + $m) -Encoding UTF8 } catch {} }",
    'function Start-Exe([string]$p) {',
    '  if (-not $p) { return $false }',
    '  if (-not (Test-Path -LiteralPath $p)) { return $false }',
    '  $wd = Split-Path -LiteralPath $p',
    '  try {',
    '    Start-Process -LiteralPath $p -WorkingDirectory $wd',
    "    Log 'spawned literal'",
    '    return $true',
    '  } catch {',
    "    Log ('literal failed: ' + $_.Exception.Message)",
    '  }',
    '  try {',
    '    $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '    $psi.FileName = $p',
    '    $psi.WorkingDirectory = $wd',
    '    $psi.UseShellExecute = $true',
    '    [void][System.Diagnostics.Process]::Start($psi)',
    "    Log 'spawned shell'",
    '    return $true',
    '  } catch {',
    "    Log ('shell failed: ' + $_.Exception.Message)",
    '  }',
    '  try {',
    "    $arg = '/c start \"\" /D \"' + $wd + '\" \"' + $p + '\"'",
    "    Start-Process -FilePath 'cmd.exe' -ArgumentList $arg -WindowStyle Hidden",
    "    Log 'spawned cmd'",
    '    return $true',
    '  } catch {',
    "    Log ('cmd failed: ' + $_.Exception.Message)",
    '  }',
    '  return $false',
    '}',
    // v2.5.2: стартуем первый живой exe из списка (раньше пара Start-Exe
    // подряд могла поднять сразу два приложения)
    'function Start-Any([string[]]$paths) {',
    '  foreach ($p in $paths) { if ($p -and (Start-Exe $p)) { return $true } }',
    '  return $false',
    '}',
    "$mtx = New-Object System.Threading.Mutex($false, 'Global\\meow-updater')",
    "if (-not $mtx.WaitOne(0)) { Log 'another updater is already running'; exit 1 }",
    "Log ('start main=' + $MainPid + ' wrap=' + $WrapPid)",
    "if (-not (Test-Path -LiteralPath $Src)) { Log 'src missing'; [void](Start-Any @($Old, $Dst)); exit 1 }",
    // v2.5.2: глобальный try — любое исключение ниже уводит в catch со
    // стартом лучшего доступного exe. Тело НЕ пере-индентировано (лишний дифф).
    'try {',
    'foreach ($p in @($MainPid, $WrapPid)) {',
    '  if ($p -le 1) { continue }',
    '  for ($i = 0; $i -lt 900; $i++) { if (-not (Get-Process -Id $p -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 200 }',
    '}',
    '$toFree = @($Dst, $Old) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique',
    'foreach ($f in $toFree) {',
    '  $okf = $false',
    '  for ($i = 0; $i -lt 240; $i++) {',
    "    try { $fs = [System.IO.File]::Open($f, 'Open', 'ReadWrite', 'None'); $fs.Close(); $okf = $true; break } catch { Start-Sleep -Milliseconds 500 }",
    '  }',
    '  if (-not $okf) {',
    "    Log ('never free ' + $f)",
    '    [void](Start-Any @($Old, $Dst))',
    '    exit 1',
    '  }',
    '}',
    "$new = $Dst + '.new'",
    // v2.5.2: копируем с ретраями — антивирус может недолго держать
    // свежескачанный exe (главный виновник «скачано, но не открывается»)
    '$copied = $false',
    'for ($i = 0; $i -lt 10; $i++) {',
    '  try {',
    '    Copy-Item -LiteralPath $Src -Destination $new -Force',
    '    if ((Get-Item -LiteralPath $new).Length -ne (Get-Item -LiteralPath $Src).Length) { throw ' + "'size mismatch'" + ' }',
    '    $copied = $true',
    '    break',
    '  } catch {',
    "    Log ('copy attempt ' + $i + ' failed: ' + $_.Exception.Message)",
    '    Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue',
    '    Start-Sleep -Seconds 2',
    '  }',
    '}',
    "if (-not $copied) { Log 'copy never succeeded'; [void](Start-Any @($Old, $Dst)); exit 1 }",
    'if (Test-Path -LiteralPath $Dst) {',
    '  try {',
    "    [System.IO.File]::Replace($new, $Dst, $Dst + '.old')",
    "    Log 'swapped with backup'",
    '  } catch {',
    "    Log ('replace failed: ' + $_.Exception.Message)",
    "    Move-Item -LiteralPath $Dst -Destination ($Dst + '.old') -Force -ErrorAction SilentlyContinue",
    '    Move-Item -LiteralPath $new -Destination $Dst -Force',
    "    Log 'moved (replace unavailable)'",
    '  }',
    '} else {',
    '  Move-Item -LiteralPath $new -Destination $Dst -Force',
    "  Log 'created stable exe'",
    '}',
    '$keepOld = $false',
    '$started = Start-Exe $Dst',
    'if (-not $started -and $Old) {',
    '  $started = Start-Exe $Old',
    "  if ($started) { $keepOld = $true; Log 'fell back to old exe' }",
    '}',
    "if (-not $started) { Log 'could not spawn any exe' }",
    'if (-not $keepOld -and $Old -and ($Old.ToLower() -ne $Dst.ToLower())) {',
    '  Remove-Item -LiteralPath $Old -Force -ErrorAction SilentlyContinue',
    "  Remove-Item -LiteralPath ($Old + '.old') -Force -ErrorAction SilentlyContinue",
    "  Log 'removed old named exe'",
    '}',
    "$srcL = $Src.ToLower(); $dstL = $Dst.ToLower(); $oldL = if ($Old) { $Old.ToLower() } else { '' }",
    'if ($srcL -ne $dstL -and $srcL -ne $oldL) {',
    '  Remove-Item -LiteralPath $Src -Force -ErrorAction SilentlyContinue',
    '}',
    // v2.5.2: глобальный catch — непредвиденный throw не оставляет стол пустым
    "} catch {",
    "  Log ('FATAL: ' + $_.Exception.Message)",
    '  [void](Start-Any @($Old, $Dst))',
    '  exit 1',
    '}',
  ].join('\n')
  fs.writeFileSync(UPDATER_PS1(), script, 'utf8')
  return UPDATER_PS1()
}

// Запускает внешний обновитель. Promise<boolean>: true — powershell жив и не
// умер в первые полторы секунды (значит взял мьютекс и ждёт нас); false —
// spawn провалился ИЛИ скрипт мгновенно вышел (AppLocker/политика запретили
// powershell, либо уже крутится второй обновитель). false => не выходим:
// обновление остаётся pending и попробует снова на следующем старте.
function launchExternalUpdater(opts = {}) {
  let ps1Path
  try {
    ps1Path = writeExternalUpdater()
  } catch (e) {
    console.error('[updater] не удалось записать meow-updater.ps1:', e)
    return Promise.resolve(false)
  }
  const src = opts.src || UPDATE_FILE()
  const dst = opts.dst || getStableExePath()
  const old = opts.old || getUserExePath()
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', ps1Path,
    '-MainPid', String(process.pid),
    '-WrapPid', String(wrapperPid()),
    '-Src', src,
    '-Dst', dst,
    '-Old', old,
    '-Log', UPDATER_LOG(),
  ]
  return new Promise((resolve) => {
    let settled = false
    const fail = () => { if (!settled) { settled = true; resolve(false) } }
    const win = () => { if (!settled) { settled = true; resolve(true) } }
    let child
    try {
      child = spawn('powershell.exe', args, { detached: true, stdio: 'ignore', windowsHide: true })
    } catch (e) {
      console.error('[updater] powershell spawn threw:', e)
      fail()
      return
    }
    child.on('error', (e) => { console.error('[updater] powershell spawn failed:', e); fail() })
    child.on('exit', (code) => {
      // мгновенный ненулевой выход = запуск отклонён (второй мьютекс/AppLocker)
      if (code !== null && code !== 0) fail()
    })
    child.unref()
    setTimeout(win, 1500)
  })
}

// Скачивает exe с прогресс-баром и готовит подмену через внешний обновитель.
// Никогда не трогает пользовательский exe изнутри процесса (см. шапку блока).
async function runUpdate(info) {
  updateAbort = new AbortController() // новый на каждый запуск — прошлый AbortError не мешает повтору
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
  stampWindowsIdentity(updaterWindow)
  loadHtml(updaterWindow, path.join(__dirname, 'updater', 'index.html'), {
    from: local,
    to: String(info.version || '?'),
  })
  updaterWindow.once('ready-to-show', () => updaterWindow.show())
  updaterWindow.on('closed', () => {
    updaterWindow = null
    updateAbort?.abort() // закрыли окно — cancels скачивание
    try { fs.unlinkSync(UPDATE_PART()) } catch {} // недокачанный обрывок нам не нужен
  })

  const send = (data) => {
    if (updaterWindow && !updaterWindow.isDestroyed()) {
      updaterWindow.webContents.send('update:progress', data)
    }
  }

  let out = null // пишущий поток — нужен в catch, чтобы прибить при сбое
  try {
    const auth = getAuthHeader()
    const r = await fetch(`${MEOW_API}/download/${encodeURIComponent(info.exe)}`, {
      headers: auth ? { Authorization: auth } : {},
      signal: updateAbort.signal,
    })
    if (!r.ok) throw new Error('сервер ответил HTTP ' + r.status)
    const total = Number(r.headers.get('content-length')) || 0
    if (!total) throw new Error('сервер не отдал размер файла (content-length)')

    // Качаем в .part: недокачанный обрывок никогда не станет «готовым» файлом
    const partPath = UPDATE_PART()
    try { fs.unlinkSync(partPath) } catch {}
    out = fs.createWriteStream(partPath)
    // Ошибка диска (место кончилось и т.п.) не должна ронять приложение:
    // фиксируем и прерываем скачивание.
    let streamErr = null
    out.on('error', (e) => { streamErr = e; updateAbort.abort() })
    let received = 0
    const { Readable } = require('stream')
    const { once } = require('events')
    for await (const chunk of Readable.fromWeb(r.body)) {
      if (streamErr) throw streamErr
      received += chunk.length
      if (!out.write(chunk)) await once(out, 'drain') // backpressure: не копим exe в памяти
      send({ stage: 'download', received, total })
    }
    if (streamErr) throw streamErr
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())))

    send({ stage: 'install' })
    // Целиком? content-length у нас только свой сервер — ему и верим
    const st = fs.statSync(partPath)
    if (st.size !== total) throw new Error('скачалось не всё: ' + st.size + ' из ' + total + ' байт')
    // Это вообще exe? (MZ-заголовок Windows — отсекает HTML-страницы ошибок и пр.)
    const fdMagic = fs.openSync(partPath, 'r')
    try {
      const magic = Buffer.alloc(2)
      fs.readSync(fdMagic, magic, 0, 2, 0)
      if (magic[0] !== 0x4d || magic[1] !== 0x5a) throw new Error('скачанный файл не похож на exe — сервер отдал не то')
    } finally { fs.closeSync(fdMagic) }
    // Если version.json отдаёт sha256 (необязательно) — сверяем, битые куски не ставим
    if (info.sha256) {
      const h = crypto.createHash('sha256').update(fs.readFileSync(partPath)).digest('hex')
      if (h !== String(info.sha256).toLowerCase()) throw new Error('файл обновления побился при скачивании')
    }
    try { fs.unlinkSync(UPDATE_FILE()) } catch {}   // хвост от прошлой попытки
    fs.renameSync(partPath, UPDATE_FILE())

    // Отложенное обновление: если внешний обновитель не осилит (powershell
    // запрещён политикой, выключили комп до подмены и т.п.) — применим на
    // следующем старте (applyPendingUpdate зовёт тот же внешний путь), не теряя.
    savePendingUpdate(info)

    const ok = await launchExternalUpdater()
    if (!ok) throw new Error(
      'не удалось запустить внешнее обновление (powershell запрещён?). ' +
      'Обновление отложено: перезапусти приложение или скачай exe с desk.miew.ru/download/'
    )
    send({ stage: 'done' })

    // Выходим сами: новый exe стартует ps1-скриптом ПОСЛЕ полного нашего
    // выхода — так он не упрётся в single-instance lock и не сдохнет молча.
    setTimeout(() => {
      isQuiting = true
      app.exit(0)
    }, 700)
  } catch (e) {
    console.error('[updater]', e)
    if (out) { try { out.destroy() } catch {} } // закрыть поток, иначе unlink .part получит EBUSY
    // Файлы не трогаем: .part чистится при закрытии окна, а готовый
    // meow-update.exe может пригодиться pending-пути на следующем старте.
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
// Если внешний обновитель не довёл дело до конца (powershell не поднялся,
// комп выключили до подмены) — инфо о скачанном meow-update.exe лежит в
// userData/pending-update.json. На следующем старте снова зовём внешний
// путь (переименовывать изнутри живого portable — та же ошибка EBUSY).
// После 2 неудач пользователю показываем окно с ручным сценарием — не молчим.

const PENDING_UPDATE_FILE = 'pending-update.json'

function getPendingUpdatePath() {
  return path.join(app.getPath('userData'), PENDING_UPDATE_FILE)
}

function savePendingUpdate(info, attempts) {
  const data = {
    tmpPath: UPDATE_FILE(), // готовый скачанный exe ждёт своей очереди
    version: String(info.version || '?'),
    exe: info.exe,
    fromVersion: app.getVersion(),
    attempts: attempts || 0,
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
  for (const f of [getPendingUpdatePath(), UPDATE_PART(), UPDATE_FILE()]) {
    try { fs.unlinkSync(f) } catch {}
  }
}

// При старте: если есть отложенное обновление — запускаем внешний
// обновитель и выходим (он подменит exe, когда мы оба завершимся, и
// стартует новую версию). Возвращает true если приложение сейчас закроется.
async function applyPendingUpdate() {
  if (!app.isPackaged) return false // в dev не делаем
  try {
    return await doApplyPendingUpdate()
  } catch (e) {
    // Синхронные сбои (диск, права) не должны ронять старт приложения
    console.error('[updater] applyPendingUpdate failed, попробуем на следующем старте:', e)
    return false
  }
}

async function doApplyPendingUpdate() {
  const pending = readPendingUpdate()
  if (!pending) return false

  // Уже на целевой версии — pending применился когда-то ранее, чистим хвосты
  if (pending.version && !isNewerVersion(pending.version, app.getVersion())) {
    clearPendingUpdate()
    return false
  }

  if (!fs.existsSync(UPDATE_FILE())) {
    clearPendingUpdate() // файл кто-то унёс — триггерить нечего
    return false
  }

  // Не зацикливаемся: после 2 пустых внешних попыток — ручное обновление
  const attempts = Number(pending.attempts) || 0
  if (attempts >= 2) {
    clearPendingUpdate()
    dialog.showMessageBox({
      type: 'warning',
      title: 'мяу — обновление',
      message: 'Не получилось обновиться автоматически 😿',
      detail: 'Скачай свежий exe со страницы desk.miew.ru/download/ (логин-пароль те же, что от борды) ' +
        'и запусти его. Старый файл после этого можно удалить.',
      buttons: ['Понятно'],
    }).catch(() => {})
    return false
  }
  pending.attempts = attempts + 1
  fs.writeFileSync(getPendingUpdatePath(), JSON.stringify(pending, null, 2))

  console.log('[updater] applying pending update via external updater, version', pending.version)
  const ok = await launchExternalUpdater()
  if (!ok) {
    // powershell не поднялся — не выходим и не мешаем работе; попробуем
    // на следующем старте, после лимита покажем диалог и чистим.
    console.error('[updater] external updater failed to start; will retry next launch')
    return false
  }
  setTimeout(() => {
    isQuiting = true
    app.exit(0)
  }, 500)
  return true
}

// (renameWithRetry удалён v2.0.2: в portable переименовывать работающий
// пользовательский exe изнутри бесполезно — обёртка NSIS держит файл весь
// сеанс без FILE_SHARE_DELETE; подмену делает внешний ps1-обновитель.)

// хвост от прошлого обновления: exe.old рядом — прибираем на старте.
// ВАЖНО: если основного exe не оказалось (неудачное обновление прошлых версий
// обрывалось между rename и откатом), .old — единственная уцелевшая копия:
// сначала возвращаем его на место, и только потом чистим. Иначе молчаливое
// удаление .old добивало бы приложение навсегда.
function cleanupOldExe() {
  if (!app.isPackaged) return
  const exePath = getUserExePath()
  const oldPath = exePath + '.old'
  try {
    if (!fs.existsSync(exePath) && fs.existsSync(oldPath)) {
      fs.copyFileSync(oldPath, exePath) // воскрешаем старую версию
    }
    if (fs.existsSync(exePath)) fs.unlinkSync(oldPath)
  } catch (e) {
    console.error('[cleanupOldExe]', e)
  }
}

// ─── Виджеты на рабочий стол ───

// v2.4.3: сохранение позиций/размеров/закрепления виджетов между перезапусками.
// Файл: userData/widget-positions.json
// Формат: { "taskId": { x, y, width, height, pinned } }
function getWidgetStatesPath() {
  return path.join(app.getPath('userData'), 'widget-positions.json')
}
function loadWidgetStates() {
  try {
    const p = getWidgetStatesPath()
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'))
    }
  } catch (e) {
    console.error('[widget-states] load error', e)
  }
  return {}
}
function saveWidgetState(taskId, state) {
  try {
    const p = getWidgetStatesPath()
    const all = loadWidgetStates()
    all[String(taskId)] = state
    fs.writeFileSync(p, JSON.stringify(all, null, 2))
  } catch (e) {
    console.error('[widget-states] save error', e)
  }
}
function removeWidgetState(taskId) {
  try {
    const p = getWidgetStatesPath()
    const all = loadWidgetStates()
    delete all[String(taskId)]
    fs.writeFileSync(p, JSON.stringify(all, null, 2))
  } catch (e) {
    console.error('[widget-states] remove error', e)
  }
}

// v2.5.7: «Убрать со стола» раньше не отличалось от программного закрытия —
// pollWidgets (тик раз в 30с, плюс любой widget:refresh / «Отложить» /
// «Выполнено» зовут pollWidgets немедленно) видел «задача всё ещё todo,
// shouldAutoOpen проходит, виджета нет» и пересоздавал окно. Виджет
// «возвращался» через пару секунд. Теперь отказ пользователя хранится
// отдельно (userData/widget-dismissed.json, taskId → время отказа):
//   - pollWidgets не автооткрывает dismissed-задачи;
//   - отказ снимается, когда задача выполнена/исчезла из todo
//     (recurrence-задача откроется в свой следующий цикл) или когда
//     пользователь явно попросил показать виджет (кнопка StickyNote
//     на борде / трей «Показать все виджеты»).
function getDismissedPath() {
  return path.join(app.getPath('userData'), 'widget-dismissed.json')
}
function loadDismissed() {
  try {
    const raw = JSON.parse(fs.readFileSync(getDismissedPath(), 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}
function dismissWidget(taskId) {
  try {
    const all = loadDismissed()
    all[String(taskId)] = new Date().toISOString()
    fs.writeFileSync(getDismissedPath(), JSON.stringify(all, null, 2))
  } catch (e) {
    console.error('[widget-dismissed] save error', e)
  }
}
function undismissWidget(taskId) {
  try {
    const all = loadDismissed()
    if (Object.prototype.hasOwnProperty.call(all, String(taskId))) {
      delete all[String(taskId)]
      fs.writeFileSync(getDismissedPath(), JSON.stringify(all, null, 2))
    }
  } catch (e) {
    console.error('[widget-dismissed] remove error', e)
  }
}

function createWidget(taskId, initialTask) {
  if (widgetWindows.has(taskId)) return // уже открыт

  // v2.4.3: читаем сохранённые позицию/размер/закрепление
  const savedStates = loadWidgetStates()
  const saved = savedStates[String(taskId)] || {}
  const offset = (widgetWindows.size % 8) * 40

  const widget = new BrowserWindow({
    // v2.5.2: по просьбе владельца виджеты по умолчанию открываются
    // минимальным размером 250×250; растянуть можно до проектных 530×500
    width: saved.width || 250,
    height: saved.height || 250,
    minWidth: 250,
    minHeight: 250,
    maxWidth: 530,
    maxHeight: 500,
    x: saved.x ?? (120 + offset),
    y: saved.y ?? (120 + offset),
    frame: false,
    transparent: true,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    title: 'мяу',
    show: false,
    hasShadow: false,
    minimizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'widget', 'preload.js'),
    },
  })

  // v2.4.3: если был закреплён — восстанавливаем
  if (saved.pinned) {
    widget.setAlwaysOnTop(true, 'screen-saver')
  }

  // v2.2.1: подстраховка — если минимизацию всё же вызвали (Alt+Space → Minimize),
  // сразу разворачиваем обратно. Иначе виджет пропадает без возможности вернуть.
  widget.on('minimize', () => {
    widget.restore()
  })

  // v2.2.10: setResizable(true) — размер можно менять (min 250×250, max 530×500).
  // setMaximizable/setMinimizable остались false — не нужно.
  widget.setMaximizable(false)
  widget.setMinimizable(false)

  stampWindowsIdentity(widget)
  // taskId уходит через task:update / get-task, не через ?query в file://
  widget.loadFile(path.join(__dirname, 'widget', 'index.html'))
  widget.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[widget] did-fail-load', code, desc)
    widget.webContents.executeJavaScript(
      `document.documentElement.innerHTML = ${JSON.stringify(
        '<body style="font-family:Segoe UI,sans-serif;background:#FFF5F7;color:#C2185B;padding:24px">ня, виджет не загрузился. Нажми «Обновить виджеты» в трее.</body>'
      )}`,
      true,
    ).catch(() => {})
  })

  widget.once('ready-to-show', () => {
    // v2.3.9: сначала добавляем класс .appearing (opacity:0, scale:0.9),
    // потом show() — чтобы окно появилось уже в начальном состоянии анимации.
    // Раньше show() → потом класс → окно моргало (показалось, потом анимация).
    widget.webContents.executeJavaScript(`
      const w = document.getElementById('widget')
      if (w) {
        w.classList.add('appearing')
        // force reflow чтобы класс применился до show()
        void w.offsetWidth
      }
    `, true).then(() => {
      widget.show()
      // Анимация запустилась (класс .appearing уже стоит).
      // Убираем класс через 300ms — к тому времени анимация закончится.
      setTimeout(() => {
        if (!widget.isDestroyed()) {
          widget.webContents.executeJavaScript(
            "document.getElementById('widget')?.classList.remove('appearing')",
            true
          ).catch(() => {})
        }
      }, 350)
    }).catch(() => {
      widget.show()
    })
  })

  // B10: после загрузки рендерера пушим ему актуальный таск из кэша
  widget.webContents.on('did-finish-load', () => {
    const fresh = lastTasksCache.find(t => String(t.id) === String(taskId))
    const task = fresh || initialTask
    if (task) widget.webContents.send('task:update', task)
  })

  widget.on('closed', () => {
    // v2.4.3: НЕ удаляем сохранённое состояние при закрытии —
    // задача может вернуться в todo, и виджет откроется на старом месте.
    // Состояние удаляется только когда задача выполнена (done) — см. pollWidgets.
    for (const [tid, w] of widgetWindows) {
      if (w === widget) {
        widgetWindows.delete(tid)
        break
      }
    }
  })

  // v2.4.3: сохраняем позицию и размер при move/resize (debounce 500ms)
  let saveTimer = null
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (widget.isDestroyed()) return
      const [x, y] = widget.getPosition()
      const [width, height] = widget.getSize()
      const pinned = widget.isAlwaysOnTop()
      saveWidgetState(taskId, { x, y, width, height, pinned })
    }, 500)
  }
  widget.on('move', scheduleSave)
  widget.on('resize', scheduleSave)

  // v2.2.9: контекстное меню через 'system-context-menu' событие окна.
  // Это Electron API, которое перехватывает системное меню Windows ДО
  // того, как оно появится. Работает даже в -webkit-app-region: drag зонах
  // (в отличие от webContents.on('context-menu')).
  widget.on('system-context-menu', (event, point) => {
    event.preventDefault()
    // v2.2.6: динамическое меню в зависимости от статуса задачи.
    // todo → только 'Взять в работу' + 'Отложить' + 'Убрать'.
    //   Кнопки 'Выполнено' НЕТ — пока не взята в работу.
    // in_progress → только 'Выполнено' + 'Отложить' + 'Убрать'.
    //   Кнопки 'Взять в работу' НЕТ — уже в работе.
    const task = lastTasksCache.find(t => String(t.id) === String(taskId))
    const status = task?.status || 'todo'
    const isInProgress = status === 'in_progress'

    const items = []
    if (!isInProgress) {
      // todo — показываем 'Взять в работу', 'Выполнено' скрыто
      items.push({
        label: '▶️ Взять в работу',
        click: () => startTaskFromWidget(taskId, widget),
      })
    } else {
      // in_progress — показываем 'Выполнено', 'Взять в работу' скрыто
      items.push({
        label: '✓ Выполнено',
        click: () => completeTaskFromWidget(taskId, widget),
      })
    }
    items.push({
      label: '⏰ Отложить на 30 мин',
      click: () => postponeTaskFromWidget(taskId, widget),
    })
    items.push({ type: 'separator' })
    items.push({
      label: '🚪 Убрать со стола',
      // v2.5.7: запоминаем отказ — иначе pollWidgets пересоздаст виджет
      click: () => {
        dismissWidget(taskId)
        widget.close()
      },
    })

    const menu = Menu.buildFromTemplate(items)
    // point из 'system-context-menu' — это ЭКРАННЫЕ координаты курсора.
    // menu.popup ждёт координаты ОТНОСИТЕЛЬНО окна. Вычитаем позицию окна.
    // Иначе меню появлялось со смещением — был пустой отступ между
    // курсором и меню (особенно заметно при клике у края виджета).
    const bounds = widget.getBounds()
    const x = (point?.x ?? 0) - bounds.x
    const y = (point?.y ?? 0) - bounds.y
    menu.popup({ window: widget, x: Math.max(0, x), y: Math.max(0, y) })
  })

  widgetWindows.set(taskId, widget)
}

// v2.2.3: хелперы для контекстного меню из main process.
// Дублируют логику IPC complete-task / postpone-task, но вызываются
// напрямую из menu.popup.

// v2.2.6: взять задачу в работу — PATCH status:in_progress.
async function startTaskFromWidget(taskId, widget) {
  try {
    const r = await api(`/api/tasks?id=${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'in_progress' }),
    })
    if (r.ok) {
      pollWidgets() // пушит свежий status в виджет через task:update
    } else {
      widget.webContents.send('widget:toast', 'не получилось взять в работу 😿')
    }
  } catch (e) {
    widget.webContents.send('widget:toast', 'не получилось взять в работу 😿')
  }
}

async function completeTaskFromWidget(taskId, widget) {
  try {
    const r = await api(`/api/tasks?id=${taskId}`, {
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
    const r = await api(`/api/tasks?id=${taskId}`, {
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

let cleanupWindow = null
function openCleanupWindow() {
  if (cleanupWindow && !cleanupWindow.isDestroyed()) {
    cleanupWindow.show()
    cleanupWindow.focus()
    return
  }
  cleanupWindow = new BrowserWindow({
    width: 460,
    height: 640,
    resizable: true,
    minimizable: false,
    maximizable: false,
    show: false,
    skipTaskbar: true,
    title: 'мяу — уборка',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#FFF5F7',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'cleanup', 'preload.js'),
    },
  })
  stampWindowsIdentity(cleanupWindow)
  cleanupWindow.loadFile(path.join(__dirname, 'cleanup', 'index.html'))
  cleanupWindow.once('ready-to-show', () => cleanupWindow.show())
  cleanupWindow.on('closed', () => { cleanupWindow = null })
}

ipcMain.handle('cleanup:scan', async () => {
  return cleanup.scan(app, getUserExePath(), process.execPath)
})
ipcMain.handle('cleanup:ghosts', async () => {
  // Жёсткая чистка: все записи мяу кроме текущей + кэш TrayNotify +
  // перезапуск проводника. Иначе страница параметров Windows не обновляется.
  return cleanup.cleanGhosts(app, getUserExePath(), {
    execPath: process.execPath,
    aggressive: true,
    restartExplorer: true,
    wipeCache: true,
  })
})
ipcMain.handle('cleanup:delete-exes', async (_e, files) => {
  return cleanup.deleteFiles(Array.isArray(files) ? files : [], getUserExePath())
})
ipcMain.handle('cleanup:uninstall', async (_e, opts) => {
  try { if (autoLauncher) await autoLauncher.disable() } catch {}
  cleanup.launchUninstaller(app, {
    currentExe: getUserExePath(),
    pid: process.pid,
    removeUserData: !!(opts && opts.removeUserData),
  })
  isQuiting = true
  setTimeout(() => app.exit(0), 400)
  return { ok: true }
})

// IPC: закрыть виджет (из контекстного меню)
ipcMain.on('close-widget', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win) {
    for (const [tid, w] of widgetWindows) {
      if (w === win) {
        // v2.5.7: это закрытие по кнопке пользователя — запоминаем отказ,
        // чтобы pollWidgets не открыл виджет заново через полминуты
        dismissWidget(tid)
        widgetWindows.delete(tid)
        break
      }
    }
    win.close()
  }
})

// Открыть виджет для конкретной задачи с борды — нативная кнопка StickyNote
// на карточке (рендерится в meow-app, task-card.tsx; до v2.5.0 инжектировалась
// из main и наезжала на другие иконки карточки).
// Не зависит от фильтра shouldAutoOpen — открывает любую задачу из кэша
// pollWidgets (household, todo/in_progress, исполнитель «я» или «Общая»).
ipcMain.on('board:show-widget', (event, taskId) => {
  if (!taskId) return
  // v2.5.7: явная просьба показать — снимаем прошлый отказ («убрал со стола»)
  undismissWidget(taskId)
  // Ищем задачу в кэше
  const task = lastTasksCache.find(t => String(t.id) === String(taskId))
  if (!task) {
    // Может быть в кэше, но не подошла под фильтр shouldAutoOpen.
    // Опросим API принудительно, потом откроем.
    pollWidgets().then(() => {
      const fresh = lastTasksCache.find(t => String(t.id) === String(taskId))
      if (fresh) {
        if (!widgetWindows.has(taskId)) {
          createWidget(taskId, fresh)
        } else {
          const w = widgetWindows.get(taskId)
          if (w && !w.isDestroyed() && !w.isVisible()) w.show()
          w?.focus()
        }
      }
    })
    return
  }
  if (!widgetWindows.has(taskId)) {
    createWidget(taskId, task)
  } else {
    const w = widgetWindows.get(taskId)
    if (w && !w.isDestroyed() && !w.isVisible()) w.show()
    w?.focus()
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
      widget.setAlwaysOnTop(next, 'screen-saver')
      console.log(`[widget ${taskId}] alwaysOnTop: ${current} → ${next}`)
      // v2.4.3: сохраняем состояние закрепления
      const [x, y] = widget.getPosition()
      const [width, height] = widget.getSize()
      saveWidgetState(taskId, { x, y, width, height, pinned: next })
      return { pinned: next }
    }
  }
  console.warn('widget:toggle-pin: виджет не найден в widgetWindows')
  return { pinned: false }
})

// v2.2.4: перетаскивание окна через JS (вместо -webkit-app-region: drag).
// Рендерер шлёт widget:drag с начальной позицией клика (dx, dy внутри окна).
// Main запоминает смещение и двигает окно по mousemove (через setInterval
// на screen.getCursorScreenPoint()), пока не получит widget:drag-end.
let activeDrag = null // { widget, dx, dy }
ipcMain.on('widget:drag', (event, dx, dy) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return
  // Смещение: позиция клика внутри окна → относительно screen.
  // window.getPosition() = top-left экрана. cursor - position = смещение
  // курсора от top-left окна. dx, dy = позиция клика внутри окна.
  // Чтобы курсор оставался в точке клика:
  //   newWindowX = cursorX - dx
  //   newWindowY = cursorY - dy
  activeDrag = { widget: win, dx, dy }
  if (!activeDrag.timer) {
    activeDrag.timer = setInterval(() => {
      if (!activeDrag || !activeDrag.widget || activeDrag.widget.isDestroyed()) {
        if (activeDrag?.timer) clearInterval(activeDrag.timer)
        activeDrag = null
        return
      }
      const cursor = screen.getCursorScreenPoint()
      activeDrag.widget.setPosition(cursor.x - activeDrag.dx, cursor.y - activeDrag.dy)
    }, 16) // ~60fps
  }
})

ipcMain.on('widget:drag-end', (event) => {
  if (activeDrag?.timer) clearInterval(activeDrag.timer)
  activeDrag = null
})

// Подстраховка: если кнопка отпущена глобально (даже вне окна), остановить drag.
// Это событие глобальное — Electron кидает его даже когда мышь вне окна.
ipcMain.on('widget:drag-end-global', () => {
  if (activeDrag?.timer) clearInterval(activeDrag.timer)
  activeDrag = null
})

// IPC: отметить задачу выполненной
ipcMain.handle('complete-task', async (event, taskId) => {
  try {
    await api(`/api/tasks?id=${taskId}`, {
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
    await api(`/api/tasks?id=${taskId}`, {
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
  if (!mainWindow || mainWindow.isDestroyed()) return cachedCurrentUser
  try {
    const raw = await mainWindow.webContents.executeJavaScript(
      "localStorage.getItem('meow-store')",
      true
    )
    if (!raw) return cachedCurrentUser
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
    // v2.3.3: фильтруем задачи по текущему пользователю.
    // Виджет открывается только для задач, где исполнитель = я (me) или Общая (both).
    // Если assignedTo != me и != both (например, polechka когда я kitty) —
    // НЕ показываем, даже если я создатель задачи.
    // Если me === null (не удалось определить) — fallback: показываем все.
    const visibleTasks = (j.tasks || [])
      .filter(t => t.status === 'todo' || t.status === 'in_progress')
      .filter(t => {
        if (!me) return true
        return t.assignedTo === me || t.assignedTo === 'both'
      })
    lastTasksCache = visibleTasks

    // Создать виджеты для новых задач (todo или in_progress)
    // v2.5.8: автооткрытие синхронно напоминалке meow-app (reminder-rules):
    //   - urgent — сразу;
    //   - remindEvery5Min (nag) — nag стартует с dueAt («5 мин с …»);
    //     нет dueAt или уже просрочено — сразу;
    //   - recurrence (daily/weekly/…) — сразу, таблетки и т.п.;
    //   - dueAt — в момент напоминания (= dueAt, включая просроченные).
    //     До v2.5.8 открывались за 24ч — «уборка ЦЗ» висела на столе задолго
    //     до 20:58, хотя напоминалка в meow-app молчала.
    // Остальные — в кэше; tray → «Показать все виджеты».
    // Уже открытые НЕ закрываем.
    const shouldAutoOpen = (t) => {
      if (t.priority === 'urgent') return true
      if (t.remindEvery5Min) {
        if (!t.dueAt) return true
        return new Date(t.dueAt).getTime() <= Date.now()
      }
      if (t.recurrence) return true
      if (t.dueAt) {
        return new Date(t.dueAt).getTime() <= Date.now()
      }
      return false
    }

    // v2.5.7: задачи, убранные со стола пользователем («Убрать со стола»),
    // не автооткрываем — иначе виджет «возвращался» через пару секунд
    const dismissed = loadDismissed()

    // Создать виджеты только для подходящих задач (если ещё не открыты)
    for (const task of visibleTasks) {
      if (!widgetWindows.has(task.id) && !dismissed[String(task.id)] && shouldAutoOpen(task)) {
        createWidget(task.id, task)
      }
    }

    // Закрыть виджеты для задач, которые больше не в todo/in_progress
    // (т.е. выполнены или удалены) + пушить обновления в оставшиеся.
    for (const [taskId, win] of widgetWindows) {
      const stillVisible = visibleTasks.find(t => String(t.id) === String(taskId))
      if (!stillVisible) {
        win.close()
        widgetWindows.delete(taskId)
        // v2.4.3: задача выполнена/удалена — удаляем сохранённую позицию,
        // чтобы при пересоздании такой же задачи виджет встал на дефолтное место.
        removeWidgetState(taskId)
        // v2.5.7: отказ («убрал со стола») больше не актуален — задача
        // выполнена/исчезла; recurrence-задача откроется в свой следующий цикл
        undismissWidget(taskId)
      } else if (!win.webContents.isLoading()) {
        // B10: пушим актуальные данные в уже загруженный виджет
        win.webContents.send('task:update', stillVisible)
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
      click: () => showApp(),
    },
    {
      label: 'Скрыть',
      click: () => hideApp(),
    },
    { type: 'separator' },
    {
      label: 'Показать все виджеты',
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
            // v2.5.7: явная просьба показать — снимаем отказ, если был
            undismissWidget(task.id)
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
      label: 'Уборка старых версий...',
      click: () => openCleanupWindow(),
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
      hideApp()
    } else {
      showApp()
    }
  })

  tray.on('double-click', () => {
    showApp()
  })
}

// v2.3.1: показать всё приложение — главное окно + все активные виджеты.
// Вызывается из tray (click/double-click), tray-меню 'Показать', и при
// активации приложения из панели задач (second-instance / activate).
function showApp() {
  if (mainWindow) {
    mainWindow.show()
    mainWindow.focus()
  }
  // Показываем все существующие виджеты и поднимаем их наверх.
  // v2.3.10: УБРАН трюк setAlwaysOnTop(true)→setAlwaysOnTop(false) — он
  // вызывал моргание (окно исчезало-появлялось) на Windows. Пользователь:
  // 'моргает при открытии через трей, моргание 1 раз, на 2 остается'.
  // Теперь только show() + moveTop() + focus() — без setAlwaysOnTop.
  for (const [, widget] of widgetWindows) {
    if (!widget.isDestroyed()) {
      if (!widget.isVisible()) {
        widget.show()
      }
      widget.moveTop()
      widget.focus()
    }
  }
}

// Скрыть всё приложение — главное окно + все НЕ закреплённые виджеты.
// Закреплённые виджеты (alwaysOnTop=true) остаются видимыми — пользователь
// явно попросил их держать поверх всех окон.
function hideApp() {
  if (mainWindow) mainWindow.hide()
  for (const [, widget] of widgetWindows) {
    if (!widget.isDestroyed() && widget.isVisible() && !widget.isAlwaysOnTop()) {
      widget.hide()
    }
  }
}

// ─── App lifecycle ───

async function startApp() {
  if (!tray) await createTray()
  if (!mainWindow) createWindow()
  cleanupOldExe()
  cleanup.cleanGhosts(app, getUserExePath(), { execPath: process.execPath }).catch((e) => {
    console.error('[cleanup] ghosts', e)
  })
  pollWidgets()
  if (!pollTimer) pollTimer = setInterval(pollWidgets, 30000)
  // через несколько секунд после старта молча глянем, нет ли новой версии
  setTimeout(() => checkForUpdates({ silent: true }), 8000)
}

app.whenReady().then(async () => {
  // Сначала пробуем применить отложенное обновление (если прошлый rename не вышел
  // из-за антивируса — файл сохранён в userData/meow-update.exe, инфо в pending-update.json)
  if (await applyPendingUpdate()) return // выходим, запущен новый exe

  ensureAppShortcut()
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

app.on('before-quit', () => {
  isQuiting = true
})
