import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A film's sound turned into AAC by Windows itself (its own Media Foundation decoders): for Dolby and
 * other sound Keo and the browser engine inside it cannot decode. Nothing is installed or downloaded.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Media.Transcoding.MediaTranscoder,Windows.Media,ContentType=WindowsRuntime]
$null = [Windows.Media.MediaProperties.MediaEncodingProfile,Windows.Media,ContentType=WindowsRuntime]
$all = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$op = $all | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
$act = $all | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress\`1' } | Select-Object -First 1
function Wait-Op($o, $type) { $t = $op.MakeGenericMethod($type).Invoke($null, @($o)); $t.Wait(); $t.Result }
$src = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:KEO_SOUND_FROM)) ([Windows.Storage.StorageFile])
$dir = Wait-Op ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($env:KEO_SOUND_DIR)) ([Windows.Storage.StorageFolder])
$dst = Wait-Op ($dir.CreateFileAsync($env:KEO_SOUND_NAME, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
$as = [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateM4a([Windows.Media.MediaProperties.AudioEncodingQuality]::Medium)
$tc = New-Object Windows.Media.Transcoding.MediaTranscoder
$ready = Wait-Op ($tc.PrepareFileTranscodeAsync($src, $dst, $as)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
if (-not $ready.CanTranscode) { [Console]::Error.WriteLine("cannot: $($ready.FailureReason)"); exit 3 }
$t = $act.MakeGenericMethod([double]).Invoke($null, @($ready.TranscodeAsync()))
$t.Wait()
`;

export async function soundByWindows(file: string, out: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const dir = path.dirname(out);
  fs.mkdirSync(dir, { recursive: true });
  // Its own ending while it is written: a half-made file is never taken for a whole one.
  const name = `${path.basename(out, '.m4a')}.part.m4a`;
  const made = path.join(dir, name);
  const ok = await new Promise<boolean>((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], {
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, KEO_SOUND_FROM: path.resolve(file), KEO_SOUND_DIR: path.resolve(dir), KEO_SOUND_NAME: name },
    });
    const late = setTimeout(() => p.kill(), 40 * 60_000);
    const end = (r: boolean) => {
      clearTimeout(late);
      resolve(r);
    };
    p.on('error', () => end(false));
    p.on('exit', (code) => end(code === 0));
  });
  if (!ok || !fs.existsSync(made) || fs.statSync(made).size < 1000) {
    fs.rmSync(made, { force: true });
    return false;
  }
  fs.renameSync(made, out);
  return true;
}
