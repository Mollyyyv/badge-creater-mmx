# materials-smoke.ps1 - start Edge headless against running server, then run Node CDP smoke test
param(
  [int]$Port = 9445,
  [string]$Url = "http://127.0.0.1:8080/"
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$edge = @(
  'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
  'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw 'Edge not found' }

$profile = Join-Path $env:TEMP ("badge-mat-smoke-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $profile | Out-Null
$proc = Start-Process -FilePath $edge -ArgumentList @(
  '--headless=new', '--disable-gpu', '--no-first-run',
  '--allow-file-access-from-files',
  "--remote-debugging-port=$Port", "--user-data-dir=$profile", $Url
) -PassThru

try {
  $ready = $false
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 250
    try { Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 1 | Out-Null; $ready = $true; break } catch { }
  }
  if (-not $ready) { throw "Edge debug port not ready (exited=$($proc.HasExited) code=$($proc.ExitCode))" }
  $env:CDP_PORT = "$Port"
  node (Join-Path $root 'scripts\materials-smoke.mjs') $Url
  exit $LASTEXITCODE
}
finally {
  try { & "$env:WINDIR\System32\taskkill.exe" /PID $proc.Id /T /F 2>$null | Out-Null } catch { }
  Start-Sleep -Milliseconds 300
  Remove-Item $profile -Recurse -Force -ErrorAction SilentlyContinue
}
