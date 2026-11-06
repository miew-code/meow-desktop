// Чистка следов старых portable-версий на Windows.
//
// Portable exe каждый запуск распаковывается в НОВУЮ папку %TEMP%.
// Если AppUserModelID не задан, Windows запоминает каждый такой путь
// как отдельное приложение — отсюда пачка «мяу.exe» в «выбор значков
// на панели задач». Этот модуль:
//   1) стирает мёртвые записи NotifyIconSettings / автозапуска;
//   2) находит старые exe в Downloads/Desktop и рядом с текущим;
//   3) умеет полностью удалить мяу (автозапуск + опционально userData + сам exe).
const path = require('path')
const fs = require('fs')
const os = require('os')
const { execFile } = require('child_process')

const APP_ID = 'ru.miew.meow'
const EXE_NAME_RE = /^(meow-desktop.*\.exe(?:\.old)?|мяу\.exe(?:\.old)?)$/i

function runPs1(app, body) {
  const file = path.join(app.getPath('userData'), 'meow-cleanup.ps1')
  fs.writeFileSync(file, '\uFEFF' + body, 'utf8')
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file],
      { windowsHide: true, timeout: 45000 },
      (err, stdout) => {
        resolve({ ok: !err, stdout: String(stdout || ''), error: err ? String(err.message) : null })
      },
    )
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

// Тихая чистка при старте: только реестр и автозапуск на несуществующие пути.
// Чужие exe в Downloads НЕ трогаем без явной кнопки в окне уборки.
async function cleanGhosts(app, currentExe) {
  if (process.platform !== 'win32') return { icons: 0, autostart: 0 }
  const exeEsc = currentExe.replace(/'/g, "''")
  const body = `
$ErrorActionPreference = 'SilentlyContinue'
$current = '${exeEsc}'
$icons = 0
$auto = 0
$root = 'HKCU:\\Control Panel\\NotifyIconSettings'
if (Test-Path $root) {
  Get-ChildItem $root | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath
    $exePath = $p.ExecutablePath
    if (-not $exePath) { return }
    $looksOurs = $exePath -match 'meow-desktop|мяу\\.exe|\\\\мяу\\\\'
    if (-not $looksOurs) { return }
    $alive = Test-Path -LiteralPath $exePath
    $isCurrent = [string]::Equals($exePath, $current, [StringComparison]::OrdinalIgnoreCase)
    if (-not $isCurrent -and (-not $alive -or $exePath -match '\\Temp\\')) {
      Remove-Item -LiteralPath $_.PSPath -Recurse -Force
      $script:icons++
    }
  }
}
$run = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
if (Test-Path $run) {
  $props = Get-ItemProperty $run
  $props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
    $val = [string]$_.Value
    if ($val -notmatch 'meow-desktop|мяу\\.exe|\\\\мяу\\\\') { return }
    $raw = ($val -replace '^"+|"+$','')
    $alive = Test-Path -LiteralPath $raw
    $isCurrent = [string]::Equals($raw, $current, [StringComparison]::OrdinalIgnoreCase)
    if (-not $isCurrent -and -not $alive) {
      Remove-ItemProperty -Path $run -Name $_.Name -Force
      $script:auto++
    }
  }
}
Write-Output ("ICONS=" + $icons)
Write-Output ("AUTO=" + $auto)
`
  const res = await runPs1(app, body)
  const icons = Number((res.stdout.match(/ICONS=(\d+)/) || [])[1] || 0)
  const autostart = Number((res.stdout.match(/AUTO=(\d+)/) || [])[1] || 0)
  return { icons, autostart, ok: res.ok }
}

async function scan(app, currentExe) {
  const ghosts = process.platform === 'win32'
    ? await cleanGhosts(app, currentExe)
    : { icons: 0, autostart: 0 }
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
    $exePath = (Get-ItemProperty $_.PSPath).ExecutablePath
    if ($exePath -and ($exePath -match 'meow-desktop|мяу\\.exe|\\\\мяу\\\\')) {
      Remove-Item -LiteralPath $_.PSPath -Recurse -Force
    }
  }
}
Remove-Item -LiteralPath $exe -Force
Remove-Item -LiteralPath ($exe + '.old') -Force
${userDataBlock}
Remove-Item -LiteralPath $PSCommandPath -Force
`
  fs.writeFileSync(ps1, '\uFEFF' + body, 'utf8')
  return ps1
}

function launchUninstaller(app, opts) {
  const ps1 = writeUninstallScript(app, opts)
  const child = require('child_process').spawn(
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
  cleanGhosts,
  deleteFiles,
  launchUninstaller,
}
