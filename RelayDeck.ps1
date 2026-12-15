param(
  [ValidateSet('Install','Start','Restore','Uninstall','Build','Doctor','Run','CursorLogin')]
  [string]$Action='Install',
  [ValidateSet('Mint','Dusk')][string]$Theme='Mint',
  [string]$TimeZone='UTC',
  [switch]$AtLogin,
  [switch]$Usage
)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$homeDir=Join-Path $env:APPDATA 'RelayDeck'
$config=Join-Path $homeDir 'device.json'
$shortcut=Join-Path ([Environment]::GetFolderPath('Startup')) 'RelayDeck.lnk'
$taskName='RelayDeck-'+[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($Action -eq 'CursorLogin') {
  $reader=Join-Path $PSScriptRoot 'native\cursor-usage\bin\Release\net8.0-windows\CursorUsage.exe'
  if (!(Test-Path -LiteralPath $reader)) { throw 'Build RelayDeck before signing in.' }
  Start-Process -FilePath $reader -ArgumentList '--login'
  return
}
if ($Action -eq 'Uninstall') {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  }
  foreach ($file in @($shortcut,$config)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  }
  Write-Output 'Login task and pairing removed. Stop any foreground companion. Local profiles were preserved.'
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
  @{serial=$serial;adb=$adb;python=$python;usage=[bool]$Usage;atLogin=[bool]$AtLogin} | ConvertTo-Json | Set-Content -LiteralPath $config -Encoding UTF8
  if ($AtLogin) {
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $argsLine='-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$PSCommandPath+'" -Action Run'
    $job=New-ScheduledTaskAction -Execute (Get-Command powershell.exe).Source -Argument $argsLine -WorkingDirectory $PSScriptRoot
    $who=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $when=New-ScheduledTaskTrigger -AtLogOn -User $user
    $options=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([timespan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $taskName -Action $job -Principal $who -Trigger $when -Settings $options -Force | Out-Null
  } elseif (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  }
  if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut }
}
$settings=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
if ($settings.atLogin -and $Action -in 'Install','Start') {
  Start-ScheduledTask -TaskName $taskName
  Write-Output 'Requested background launch. Check companion.log for connection status.'
  return
}
$env:RELAY_USAGE=if ($settings.usage -or $Usage) { '1' } else { '0' }
$env:RELAY_ADB=$settings.adb
$env:RELAY_PYTHON=$settings.python
$env:RELAY_SERIAL=$settings.serial
if ($Action -eq 'Restore') {
  & $env:RELAY_PYTHON native/trial.py --serial $env:RELAY_SERIAL --restore
} else {
  node.exe companion/supervise.js
}
if ($LASTEXITCODE) { throw "RelayDeck $Action failed" }
