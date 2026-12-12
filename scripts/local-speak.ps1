param([switch]$SelfTest, [string]$TestPhrase = 'open chrome')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$stage = 'recognizer'
try {
Add-Type -AssemblyName System.Speech
$info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.TwoLetterISOLanguageName -eq 'en' } | Select-Object -First 1
if (!$info) { throw 'An English Windows speech recognizer is required.' }
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($info)
try {
    $command = [System.Speech.Recognition.GrammarBuilder]::new()
    $command.Culture = $info.Culture
    $command.Append([System.Speech.Recognition.Choices]::new([string[]]@('open chrome','open google chrome','hey open chrome','please open chrome','launch chrome')))
    $grammar = [System.Speech.Recognition.Grammar]::new($command)
    $grammar.Name = 'launch'
    $engine.LoadGrammar($grammar)
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $stage = 'microphone'
    if ($SelfTest) {
        $audio = [System.IO.MemoryStream]::new()
        $voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
        $voice.SetOutputToWaveStream($audio)
        $voice.Speak($TestPhrase)
        $audio.Position = 0
        $engine.SetInputToWaveStream($audio)
    } else {
        $engine.SetInputToDefaultAudioDevice()
    }
    $stage = 'recognition'
    [Console]::Error.WriteLine('IGRIS_MIC_READY')
    $result = $engine.Recognize([TimeSpan]::FromSeconds(8))
    if (!$result -or [string]::IsNullOrWhiteSpace($result.Text)) {
        @{error='No words heard. Check the Windows input level and try again.'} | ConvertTo-Json -Compress
        return
    }
    # Keep every nonempty hypothesis available for editing. Only a confident
    # command-grammar match can dispatch without manual confirmation.
    @{text=$result.Text; review=($result.Confidence -lt 0.75); launch=($result.Grammar.Name -eq 'launch' -and $result.Confidence -ge 0.75)} | ConvertTo-Json -Compress
} finally {
    $engine.Dispose()
    if ($voice) { $voice.Dispose() }
    if ($audio) { $audio.Dispose() }
}

} catch {
    $message = switch ($stage) {
        'microphone' { 'Windows could not open the default microphone. Check Settings > System > Sound > Input.' }
        'recognizer' { 'Windows could not load English speech recognition. Check the installed speech language.' }
        default { 'Windows speech recognition stopped before completing the utterance.' }
    }
    @{error=$message} | ConvertTo-Json -Compress
}
