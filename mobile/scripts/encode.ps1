# Turns the songs made by make_music.py (WAV) into the app's M4A files, with Windows' own encoder.
#   powershell -File mobile/scripts/encode.ps1 <folder with the WAV files> <folder for the M4A files>
param([string]$From, [string]$To)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Media.Transcoding.MediaTranscoder, Windows.Media, ContentType = WindowsRuntime]
[void][Windows.Media.MediaProperties.MediaEncodingProfile, Windows.Media, ContentType = WindowsRuntime]
$ext = [System.WindowsRuntimeSystemExtensions].GetMethods()
$ofResult = ($ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$ofProgress = ($ext | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress`1' })[0]
function Wait-Result($op, $type) { $t = $ofResult.MakeGenericMethod($type).Invoke($null, @($op)); [void]$t.Wait(-1); $t.Result }
$folder = Wait-Result ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync((Resolve-Path $To).Path)) ([Windows.Storage.StorageFolder])
foreach ($f in Get-ChildItem $From -Filter *.wav | Where-Object { $_.Name -notlike 'sfx-*' }) {
  $in = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
  $out = Wait-Result ($folder.CreateFileAsync($f.BaseName + '.m4a', [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
  $profile = [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateM4a([Windows.Media.MediaProperties.AudioEncodingQuality]::Medium)
  $profile.Audio = [Windows.Media.MediaProperties.AudioEncodingProperties]::CreateAac(44100, 2, 128000)
  $coder = New-Object Windows.Media.Transcoding.MediaTranscoder
  $ready = Wait-Result ($coder.PrepareFileTranscodeAsync($in, $out, $profile)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
  if (-not $ready.CanTranscode) { throw "$($f.Name): $($ready.FailureReason)" }
  $t = $ofProgress.MakeGenericMethod([double]).Invoke($null, @($ready.TranscodeAsync())); [void]$t.Wait(-1)
  "$($f.BaseName).m4a"
}
