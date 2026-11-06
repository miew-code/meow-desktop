# Чистка значков мяу в параметрах Windows.
# Вызывается из cleanup.js; Keep1/Keep2 — текущий portable exe и process.execPath.
param(
  [string]$Keep1 = '',
  [string]$Keep2 = '',
  [ValidateSet('List','Quiet','Aggressive')]
  [string]$Mode = 'Quiet',
  [switch]$RestartExplorer,
  [switch]$WipeTrayCache
)

$ErrorActionPreference = 'SilentlyContinue'
$found = 0
$deleted = 0
$kept = 0
$auto = 0

function LooksOurs([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return $false }
  $l = $p.ToLowerInvariant()
  if ($l.Contains('meow-desktop')) { return $true }
  if ($l.Contains('мяу.exe')) { return $true }
  if ($l.Contains('\мяу\')) { return $true }
  if ($l.Contains('/мяу/')) { return $true }
  if ($l.Contains('мяу —')) { return $true }
  if ($l.Contains('трекер бытовых')) { return $true }
  if ($l.Contains('electron.exe') -and ($l.Contains('meow') -or $l.Contains('мяу'))) { return $true }
  return $false
}

function IsKeep([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return $false }
  if ($Keep1 -and [string]::Equals($p, $Keep1, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  if ($Keep2 -and [string]::Equals($p, $Keep2, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  return $false
}

function PropBlob($item) {
  $bits = @()
  foreach ($prop in $item.PSObject.Properties) {
    if ($prop.Name -like 'PS*') { continue }
    $bits += [string]$prop.Value
  }
  return ($bits -join '|')
}

$root = 'HKCU:\Control Panel\NotifyIconSettings'
if (Test-Path $root) {
  Get-ChildItem $root | ForEach-Object {
    $props = Get-ItemProperty $_.PSPath
    $exePath = [string]$props.ExecutablePath
    $blob = PropBlob $props
    if (-not (LooksOurs $blob) -and -not (LooksOurs $exePath)) { return }
    $script:found++
    $keepThis = (IsKeep $exePath)
    if ($Mode -eq 'List') {
      $flag = 'GHOST'
      if ($keepThis) { $flag = 'KEEP'; $script:kept++ }
      Write-Output ("ENTRY|$flag|$exePath")
      return
    }
    if ($keepThis) {
      $script:kept++
      return
    }
    $alive = $false
    if ($exePath) { $alive = Test-Path -LiteralPath $exePath }
    $low = ''
    if ($exePath) { $low = $exePath.ToLowerInvariant() }
    $inTemp = $low.Contains('\temp\') -or $low.Contains('\tmp\')
    $shouldDelete = $false
    if ($Mode -eq 'Aggressive') { $shouldDelete = $true }
    elseif ($Mode -eq 'Quiet') { $shouldDelete = (-not $alive) -or $inTemp }
    if ($shouldDelete) {
      Remove-Item -LiteralPath $_.PSPath -Recurse -Force
      $script:deleted++
    } else {
      $script:kept++
    }
  }
}

$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (Test-Path $run) {
  $rp = Get-ItemProperty $run
  foreach ($prop in $rp.PSObject.Properties) {
    if ($prop.Name -like 'PS*') { continue }
    $val = [string]$prop.Value
    if (-not (LooksOurs $val)) { continue }
    $raw = $val.Trim('"')
    if (IsKeep $raw) { continue }
    $alive = Test-Path -LiteralPath $raw
    if ($Mode -eq 'Aggressive' -or -not $alive) {
      Remove-ItemProperty -Path $run -Name $prop.Name -Force
      $script:auto++
    }
  }
}

if ($WipeTrayCache -and $Mode -eq 'Aggressive') {
  $tn = 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\TrayNotify'
  if (Test-Path $tn) {
    Remove-ItemProperty -Path $tn -Name IconStreams -Force
    Remove-ItemProperty -Path $tn -Name PastIconsStream -Force
    Write-Output 'CACHE=1'
  }
}

Write-Output ("FOUND=" + $found)
Write-Output ("DELETED=" + $deleted)
Write-Output ("KEPT=" + $kept)
Write-Output ("AUTO=" + $auto)

if ($RestartExplorer -and $Mode -eq 'Aggressive') {
  Stop-Process -Name explorer -Force
  Start-Sleep -Milliseconds 900
  Start-Process explorer
  Write-Output 'EXPLORER=1'
}
