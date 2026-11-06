// Чистка следов старых portable-версий на Windows.
//
// Portable exe каждый запуск распаковывается в НОВУЮ папку %TEMP%.
// Windows запоминает каждый путь как отдельный значок в
// «Параметры → значки панели задач». Чистка:
//   1) записи NotifyIconSettings + автозапуск;
//   2) кэш TrayNotify (IconStreams) — иначе Параметры не забывают список;
//   3) перезапуск explorer, чтобы страница параметров обновилась;
//   4) старые exe в Downloads/Desktop;
//   5) полный uninstall.
const path = require('path')
const fs = require('fs')
const os = require('os')
const { execFile, spawn } = require('child_process')

const APP_ID = 'ru.miew.meow'
const EXE_NAME_RE = /^(meow(?:-desktop.*)?\.exe(?:\.old)?|мяу\.exe(?:\.old)?)$/i

function decodeWin(buf) {
  if (!buf) return ''
  if (!Buffer.isBuffer(buf)) return String(buf)
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le')
  let zeros = 0
  const n = Math.min(buf.length, 80)
  for (let i = 1; i < n; i += 2) if (buf[i] === 0) zeros++
  if (zeros > 8) return buf.toString('utf16le')
  return buf.toString('utf8')
}

function parseCleanOut(text) {
  const num = (key) => {
    const m = String(text || '').match(new RegExp(key + '=(\\d+)'))
    return m ? Number(m[1]) : 0
  }
  const entries = []
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.startsWith('ENTRY|')) continue
    const parts = line.split('|')
    entries.push({ keep: parts[1] === 'KEEP', path: parts.slice(2).join('|') })
  }
  return {
    found: num('FOUND'),
    deleted: num('DELETED'),
    kept: num('KEPT'),
    autostart: num('AUTO'),
    cache: /CACHE=1/.test(text),
    explorer: /EXPLORER=1/.test(text),
    entries,
  }
}

function runCleanPs1(app, { keep1, keep2, mode, restartExplorer, wipeTrayCache }) {
  const src = path.join(__dirname, 'cleanup', 'clean-icons.ps1')
  const dest = path.join(app.getPath('userData'), 'meow-cleanup.ps1')
  const raw = fs.readFileSync(src)
  const withBom = (raw.length >= 3 && raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF)
    ? raw
    : Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), raw])
  fs.writeFileSync(dest, withBom)
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', dest,
    '-Keep1', keep1 || 'none',
    '-Keep2', keep2 || 'none',
    '-Mode', mode || 'Quiet',
  ]
  if (restartExplorer) args.push('-RestartExplorer')
  if (wipeTrayCache) args.push('-WipeTrayCache')
  return new Promise((resolve) => {
    execFile('powershell.exe', args, { windowsHide: true, timeout: 60000, encoding: 'buffer' }, (err, stdout, stderr) => {
      const text = decodeWin(stdout) + '\n' + decodeWin(stderr)
      const parsed = parseCleanOut(text)
      parsed.ok = !err || parsed.deleted > 0 || parsed.found >= 0
      parsed.error = err ? String(err.message) : null
      parsed.raw = text.slice(0, 2000)
      resolve(parsed)
    })
  })
}

function safeStat(p) {
  try { return fs.statSync(p) } catch { return null }
}

function listExesIn(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((name) => EXE_NAME_RE.test(name))
      .map((name) => path.join(dir, name))
  } catch {
    return []
  }
}

function collectLeftoverExes(currentExe) {
  const home = os.homedir()
  const dirs = [
    path.dirname(currentExe),
    path.join(home, 'Desktop'),
    path.join(home, 'Downloads'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads', 'Telegram Desktop'),
  ]
  const seen = new Set()
  const found = []
  for (const dir of dirs) {
    for (const file of listExesIn(dir)) {
      const norm = path.resolve(file)
      if (seen.has(norm.toLowerCase())) continue
      seen.add(norm.toLowerCase())
      if (norm.toLowerCase() === path.resolve(currentExe).toLowerCase()) continue
      const st = safeStat(norm)
      if (!st || !st.isFile()) continue
      found.push({
        path: norm,
        sizeMb: Math.round((st.size / 1048576) * 10) / 10,
        mtime: st.mtime.toISOString().slice(0, 10),
      })
    }
  }
  return found
}

function extraUserDataDirs(app) {
  const roaming = app.getPath('appData')
  const current = app.getPath('userData')
  const candidates = ['meow-desktop', 'meow', 'Electron']
    .map((name) => path.join(roaming, name))
    .filter((dir) => dir.toLowerCase() !== current.toLowerCase() && fs.existsSync(dir))
  return candidates
}

async function listGhosts(app, currentExe, execPath) {
  if (process.platform !== 'win32') return { found: 0, kept: 0, entries: [] }
  return runCleanPs1(app, { keep1: currentExe, keep2: execPath, mode: 'List' })
}

// Тихая чистка при старте: только мёртвые/temp пути, без перезапуска проводника.
async function cleanGhosts(app, currentExe, opts = {}) {
  if (process.platform !== 'win32') return { found: 0, deleted: 0, autostart: 0 }
  const execPath = opts.execPath || process.execPath
  const aggressive = !!opts.aggressive
  return runCleanPs1(app, {
    keep1: currentExe,
    keep2: execPath,
    mode: aggressive ? 'Aggressive' : 'Quiet',
    restartExplorer: !!opts.restartExplorer,
    wipeTrayCache: !!opts.wipeCache,
  })
}

async function scan(app, currentExe, execPath) {
  const ghosts = process.platform === 'win32'
    ? await listGhosts(app, currentExe, execPath || process.execPath)
    : { found: 0, kept: 0, entries: [] }
  return {
    currentExe,
    leftovers: collectLeftoverExes(currentExe),
    extraUserData: extraUserDataDirs(app),
    userData: app.getPath('userData'),
    ghosts,
  }
}

function deleteFiles(files, currentExe) {
  const deleted = []
  const failed = []
  const current = path.resolve(currentExe).toLowerCase()
  for (const file of files) {
    const norm = path.resolve(String(file || ''))
    if (!norm || norm.toLowerCase() === current) {
      failed.push({ path: file, error: 'это текущая версия, её не удаляю' })
      continue
    }
    const name = path.basename(norm)
    if (!EXE_NAME_RE.test(name)) {
      failed.push({ path: file, error: 'не похоже на мяу.exe' })
      continue
    }
    try {
      fs.unlinkSync(norm)
      deleted.push(norm)
    } catch (e) {
      failed.push({ path: norm, error: String(e.message || e) })
    }
  }
  return { deleted, failed }
}

function writeUninstallScript(app, { currentExe, pid, removeUserData }) {
  const ps1 = path.join(os.tmpdir(), 'meow-uninstall.ps1')
  const exeEsc = currentExe.replace(/'/g, "''")
  const userDataEsc = app.getPath('userData').replace(/'/g, "''")
  const extra = extraUserDataDirs(app).map((d) => d.replace(/'/g, "''"))
  const extraBlock = extra.map((d) => `Remove-Item -LiteralPath '${d}' -Recurse -Force -ErrorAction SilentlyContinue`).join('\n')
  const userDataBlock = removeUserData
    ? `Remove-Item -LiteralPath '${userDataEsc}' -Recurse -Force -ErrorAction SilentlyContinue\n${extraBlock}`
    : extraBlock
  const body = `
$ErrorActionPreference = 'SilentlyContinue'
$pidToWait = ${Number(pid) || 0}
$exe = '${exeEsc}'
if ($pidToWait -gt 0) {
  while (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 1 }
}
Start-Sleep -Seconds 2
Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'мяу' -Force
Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'meow-desktop' -Force
Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'meow' -Force
$root = 'HKCU:\\Control Panel\\NotifyIconSettings'
if (Test-Path $root) {
  Get-ChildItem $root | ForEach-Object {
    $blob = ''
    $pr = Get-ItemProperty $_.PSPath
    foreach ($p in $pr.PSObject.Properties) { $blob += [string]$p.Value }
    $l = $blob.ToLowerInvariant()
    if ($l.Contains('meow-desktop') -or $l.Contains('мяу.exe') -or $l.Contains('трекер бытовых')) {
      Remove-Item -LiteralPath $_.PSPath -Recurse -Force
    }
  }
}
$tn = 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\TrayNotify'
Remove-ItemProperty -Path $tn -Name IconStreams -Force
Remove-ItemProperty -Path $tn -Name PastIconsStream -Force
Remove-Item -LiteralPath $exe -Force
Remove-Item -LiteralPath ($exe + '.old') -Force
${userDataBlock}
Stop-Process -Name explorer -Force
Start-Sleep -Milliseconds 800
Start-Process explorer
Remove-Item -LiteralPath $PSCommandPath -Force
`
  fs.writeFileSync(ps1, '\uFEFF' + body, 'utf8')
  return ps1
}

function launchUninstaller(app, opts) {
  const ps1 = writeUninstallScript(app, opts)
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1],
    { detached: true, stdio: 'ignore', windowsHide: true },
  )
  child.unref()
  return true
}

module.exports = {
  APP_ID,
  scan,
  listGhosts,
  cleanGhosts,
  deleteFiles,
  launchUninstaller,
}
