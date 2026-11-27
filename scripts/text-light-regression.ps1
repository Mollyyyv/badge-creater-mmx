# text-light-regression.ps1 - Start headless Edge/Chrome, then run the text/light pixel regression
#
# Usage (Windows): powershell -ExecutionPolicy Bypass -File scripts/text-light-regression.ps1
# Optional: -Port 9445 -Page <path to index.html>
#
# Note: in the DSH Windows sandbox a browser spawned by Node gets killed; here PowerShell starts it.
# On a normal machine you can also run: node scripts/text-light-regression.mjs
param(
  [int]$Port = 9445,
  [string]$Page = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $Page) { $Page = Join-Path $root "index.html" }
$candidates = @(
  "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
  "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
  (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe"),
  "C:\Program Files\Google\Chrome\Application\chrome.exe"
)
$browser = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw "Edge or Chrome not found" }
if (-not (Test-Path $Page)) { throw "Page not found: $Page" }

$profile = Join-Path $env:TEMP ("badge-textlight-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $profile | Out-Null
$url = [System.Uri]::new((Resolve-Path $Page).Path).AbsoluteUri
$proc = Start-Process -FilePath $browser -ArgumentList @(
  "--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
  "--window-size=1400,1000",
  "--remote-debugging-port=$Port", "--user-data-dir=$profile", $url
) -PassThru

try {
  $ready = $false
  for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 250
    try { Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 1 | Out-Null; $ready = $true; break } catch { }
  }
  if (-not $ready) { throw "browser debug port not ready (exited=$($proc.HasExited) code=$($proc.ExitCode))" }
  $env:CDP_PORT = "$Port"
  node (Join-Path $root "scripts\text-light-regression.mjs")
  exit $LASTEXITCODE
}
finally {
  try { & "$env:WINDIR\System32\taskkill.exe" /PID $proc.Id /T /F 2>$null | Out-Null } catch { }
  Start-Sleep -Milliseconds 300
  Remove-Item $profile -Recurse -Force -ErrorAction SilentlyContinue
}
