param([ValidateRange(1,72)][int]$Hours=8)
$end=[DateTime]::UtcNow.AddHours($Hours)
$last=[DateTime]::UtcNow
$state=''
while ([DateTime]::UtcNow -lt $end) {
  $now=[DateTime]::UtcNow
  if (($now-$last).TotalSeconds -gt 30) { Write-Output "$($now.ToString('o')) sampling gap $([int]($now-$last).TotalSeconds)s" }
  $last=$now
  try {
    $h=Invoke-RestMethod http://127.0.0.1:8891/healthz/details -TimeoutSec 3
    $next="devices=$($h.carThingsSeen) native=$($h.nativeOnline) helper=$($h.mediaHelperRunning)"
  } catch { $next='companion unreachable' }
  if ($next -ne $state) { Write-Output "$($now.ToString('o')) $next"; $state=$next }
  Start-Sleep -Seconds 10
}
Write-Output "$([DateTime]::UtcNow.ToString('o')) observation ended"
