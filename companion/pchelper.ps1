# Emits one JSON object per line on stdout:
#   {"type":"media", ...}  whenever Windows' current media session changes (polled every second)
# Reads commands from stdin, one per line: playpause | next | prev | volume:get | volume:up | volume:down
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, [Type]$type) {
    $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(3000)) { return $null }
    $task.Result
}

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asStreamForRead = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))
$mgr = $null

function Read-Thumbnail($props) {
    if (-not $props.Thumbnail) { return $null }
    $stream = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if (-not $stream) { return $null }
    $net = $null
    $ms = $null
    try {
        $net = $asStreamForRead.Invoke($null, @($stream))
        $ms = New-Object System.IO.MemoryStream
        $type = if ($stream.ContentType) { $stream.ContentType } else { 'image/png' }
        $net.CopyTo($ms)
        "data:$type;base64," + [Convert]::ToBase64String($ms.ToArray())
    } finally {
        if ($net) { $net.Dispose() }
        if ($ms) { $ms.Dispose() }
        $stream.Dispose()
    }
}

$lastArtKey = $null
$lastArtAttemptAt = [DateTime]::MinValue
$lastArtFailed = $false
function Get-Media {
    if ($null -eq $mgr) {
        $script:mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        if ($null -eq $mgr) { return }
    }
    $s = $mgr.GetCurrentSession()
    if (-not $s) {
        $script:lastArtKey = $null
        $script:lastArtFailed = $false
        return @{ type = 'media'; active = $false }
    }
    $props = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    if ($null -eq $props) { return }
    $info = $s.GetPlaybackInfo()
    $tl = $s.GetTimelineProperties()
    $key = "$($s.SourceAppUserModelId)|$($props.Title)|$($props.Artist)"
    $pos = $tl.Position.TotalSeconds
    if ($info.PlaybackStatus -eq 'Playing' -and $tl.LastUpdatedTime.Year -gt 2000) {
        $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds
    }
    $media = @{
        type = 'media'; active = $true
        app = $s.SourceAppUserModelId
        title = $props.Title; artist = $props.Artist; album = $props.AlbumTitle
        status = "$($info.PlaybackStatus)"
        position = [Math]::Round([Math]::Max(0, $pos), 1)
        duration = [Math]::Round($tl.EndTime.TotalSeconds, 1)
        key = $key
    }
    $artKey = "$key|$($props.AlbumTitle)|$([bool]$props.Thumbnail)"
    $now = [DateTime]::Now
    if ($artKey -cne $script:lastArtKey -or
        ($script:lastArtFailed -and ($now - $script:lastArtAttemptAt).TotalSeconds -ge 5)) {
        $media.art = Read-Thumbnail $props
        $script:lastArtAttemptAt = $now
        $script:lastArtKey = $artKey
        $script:lastArtFailed = ($null -eq $media.art)
    }
    $media
}

function Send($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush() }

function Send-Volume($action) {
    try {
        if (-not ('AudioVolume' -as [type])) {
            Add-Type -Path (Join-Path $PSScriptRoot 'audio-volume.cs') -ErrorAction Stop
        }
        $change = @{ get = 0; up = 5; down = -5 }[$action]
        $volume = [AudioVolume]::Adjust($change)
        Send @{ type = 'volume'; available = $true; level = $volume.Level; muted = $volume.Muted }
    } catch {
        [Console]::Error.WriteLine("Volume: " + $_.Exception.Message)
        Send @{ type = 'volume'; available = $false }
    }
}

# [Console]::In.ReadLineAsync blocks synchronously; a StreamReader over the raw handle is truly async.
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$pending = $stdin.ReadLineAsync()
$lastSignature = $null
$clock = [Diagnostics.Stopwatch]::StartNew()
$nextPollMs = 0
while ($true) {
    for ($i = 0; $i -lt 16 -and $pending.IsCompleted; $i++) {
        $cmd = $pending.Result
        if ($null -eq $cmd) { return }
        $pending = $stdin.ReadLineAsync()
        if ($cmd -match '^volume:(get|up|down)$') {
            Send-Volume $Matches[1]
            continue
        }
        $s = $mgr.GetCurrentSession()
        if ($s) {
            switch ($cmd.Trim()) {
                'playpause' { $null = Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
                'next' { $null = Await ($s.TrySkipNextAsync()) ([bool]) }
                'prev' { $null = Await ($s.TrySkipPreviousAsync()) ([bool]) }
            }
        }
        $nextPollMs = 0
    }
    if ($clock.ElapsedMilliseconds -ge $nextPollMs) {
        $m = Get-Media
        if ($null -ne $m) {
            $position = if ($m.status -eq 'Playing') { [Math]::Floor($m.position / 5) } else { $m.position }
            $signature = "$($m.active)|$($m.key)|$($m.album)|$($m.duration)|$($m.status)|$position"
            if ($signature -cne $lastSignature -or $m.ContainsKey('art')) {
                Send $m
                $lastSignature = $signature
            }
        }
        $nextPollMs = $clock.ElapsedMilliseconds + 1000
    }
    # Wake immediately for a control, otherwise sleep until the next media poll.
    $null = $pending.Wait([int][Math]::Max(0, $nextPollMs - $clock.ElapsedMilliseconds))
}
