param(
  [ValidateSet('Install','Start','Restore','Uninstall','Build','Doctor')]
  [string]$Action='Install',
  [ValidateSet('Mint','Dusk')][string]$Theme='Mint',
  [string]$TimeZone='UTC',
  [switch]$AtLogin
)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$homeDir=Join-Path $env:APPDATA 'RelayDeck'
$config=Join-Path $homeDir 'device.json'
$shortcut=Join-Path ([Environment]::GetFolderPath('Startup')) 'RelayDeck.lnk'
if ($Action -eq 'Uninstall') {
  foreach ($file in @($shortcut,$config)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  }
  Write-Output 'Login shortcut and pairing removed. Stop any running companion. Discord and Muse profiles were preserved.'
  return
}
if ($Action -in 'Build','Install') {
  $env:RELAY_THEME=$Theme
  $env:RELAY_TIMEZONE=$TimeZone
  foreach ($tool in 'node.exe','npm.cmd','cargo.exe','dotnet.exe') { Get-Command $tool -ErrorAction Stop | Out-Null }
  npm.cmd ci --prefix companion --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE) { throw 'Dependency install failed' }
  & .\native\build.ps1 -Windows
  npm.cmd test --prefix companion
  if ($LASTEXITCODE) { throw 'Companion tests failed' }
  if ($Action -eq 'Build') { return }
}
if ($Action -in 'Install','Doctor') {
  $adb=(Get-Command adb.exe).Source
  $python=(Get-Command python.exe).Source
  & $python -c 'import sys;sys.exit(sys.version_info < (3,10))'
  if ($LASTEXITCODE) { throw 'Python 3.10 or later required' }
  $devices=@(& $adb devices -l | Where-Object { $_ -match '^\S+\s+device\s+.*product:spotify-car-thing\s+.*model:Car_Thing(\s|$)' })
  if ($LASTEXITCODE -or $devices.Count -ne 1) { throw 'Connect one ADB-enabled Car Thing. Stock firmware is unsupported.' }
  $serial=($devices[0] -split '\s+')[0]
  $probe=& $adb -s $serial shell 'test "$(uname -m)" = aarch64 && test -S /run/wayland/wayland-0 && test -w /tmp && supervisorctl status chromium | grep -q RUNNING && echo compatible'
  if ($LASTEXITCODE -or ($probe -join '').Trim() -ne 'compatible') { throw 'Expected AArch64, Weston, writable /tmp and running Chromium.' }
  Write-Output 'Compatible device detected.'
  if ($Action -eq 'Doctor') { return }
  if (Get-NetTCPConnection -State Listen -LocalPort 8891 -ErrorAction SilentlyContinue) { throw 'Port 8891 in use. Stop the other companion before installing.' }
  New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
  @{serial=$serial;adb=$adb;python=$python} | ConvertTo-Json | Set-Content -LiteralPath $config -Encoding UTF8
  if ($AtLogin) {
    $link=(New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $link.TargetPath=(Get-Command powershell.exe).Source
    $link.Arguments='-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$PSCommandPath+'" -Action Start'
    $link.WorkingDirectory=$PSScriptRoot
    $link.Save()
  }
}
$settings=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
$env:RELAY_ADB=$settings.adb
$env:RELAY_PYTHON=$settings.python
$env:RELAY_SERIAL=$settings.serial
if ($Action -eq 'Restore') {
  & $env:RELAY_PYTHON native/trial.py --serial $env:RELAY_SERIAL --restore
} else {
  node.exe companion/supervise.js
}
if ($LASTEXITCODE) { throw "RelayDeck $Action failed" }
