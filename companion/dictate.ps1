# One local Windows dictation utterance per explicit mic press. No audio files.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Speech
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
try {
    $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
    $engine.SetInputToDefaultAudioDevice()
    $engine.BabbleTimeout = [TimeSpan]::FromSeconds(8)
    $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(900)
    $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(1400)
    [Console]::WriteLine('LISTENING')
    $result = $engine.Recognize([TimeSpan]::FromSeconds(8))
    if (!$result -or !$result.Text) { exit 2 }
    [Console]::WriteLine('TEXT ' + $result.Text)
} finally {
    $engine.Dispose()
}
