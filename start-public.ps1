# Publish the EcoAI backend running on this laptop to the Netlify site.
#   1. Starts the FastAPI backend (unless it is already answering on PORT, default 7860)
#   2. Opens a free Cloudflare quick tunnel -> public https://<random>.trycloudflare.com URL
#   3. Sets VITE_API_URL on the Netlify site to that URL and triggers a rebuild (~1-2 min)
#   4. Watches the tunnel every 30 s. Quick tunnels are dropped by Cloudflare when the
#      connection breaks (sleep, Wi-Fi change), so on failure it opens a new tunnel and
#      updates Netlify again automatically. Press Ctrl+C to stop.
#
# Requirements: cloudflared (winget install Cloudflare.cloudflared) and the Netlify CLI
# (npm install -g netlify-cli, then: netlify login).
# Run via start-public.cmd to avoid the "running scripts is disabled" policy.
# ASCII only so Windows PowerShell 5.1 parses it.
param(
    [string]$NetlifySite = 'waste-sorting-hgcl',
    [string]$NetlifySiteId = '663120b9-d7dd-4cb4-944c-1bc481a0ef1d',
    [int]$Port = 7860,
    [int]$CheckSeconds = 30,
    [switch]$SkipNetlify
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root 'backend'
$python = Join-Path $backend '.venv\Scripts\python.exe'
$health = "http://127.0.0.1:$Port/api/health"

function Find-Exe([string]$name, [string[]]$fallbacks) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    foreach ($f in $fallbacks) { if (Test-Path $f) { return $f } }
    throw "$name not found. Install it first (see README)."
}
function Test-Url([string]$u, [int]$timeout = 10) {
    try { Invoke-RestMethod $u -TimeoutSec $timeout | Out-Null; return $true } catch { return $false }
}
function Write-Step([string]$msg, [string]$color = 'Cyan') {
    Write-Host ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg) -ForegroundColor $color
}

$cloudflared = Find-Exe 'cloudflared' @('C:\Program Files (x86)\cloudflared\cloudflared.exe', 'C:\Program Files\cloudflared\cloudflared.exe')
$netlify = Find-Exe 'netlify.cmd' @((Join-Path $env:APPDATA 'npm\netlify.cmd'))

function Start-Backend {
    Write-Step "Starting backend on port $Port ..."
    $env:PORT = "$Port"
    $p = Start-Process -FilePath $python -ArgumentList 'run.py' -WorkingDirectory $backend -PassThru -WindowStyle Minimized
    $deadline = (Get-Date).AddMinutes(3)
    while (-not (Test-Url $health 3)) {
        if ((Get-Date) -gt $deadline -or $p.HasExited) { throw 'Backend did not start. Run start-backend.ps1 to see the error.' }
        Start-Sleep -Seconds 2
    }
    Write-Step 'Backend is up' 'Green'
    return $p
}

function Start-Tunnel {
    $log = Join-Path $env:TEMP ("ecoai-cloudflared-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Write-Step 'Opening Cloudflare tunnel ...'
    $p = Start-Process -FilePath $cloudflared -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://127.0.0.1:$Port", '--logfile', "`"$log`"") -PassThru -WindowStyle Hidden
    $u = $null
    $deadline = (Get-Date).AddMinutes(2)
    while (-not $u) {
        if ((Get-Date) -gt $deadline -or $p.HasExited) {
            if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
            throw "Tunnel did not start (no internet?). See $log"
        }
        Start-Sleep -Seconds 1
        if (Test-Path $log) {
            $m = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
            if ($m) { $u = $m.Matches[0].Value }
        }
    }
    # Wait until the tunnel actually serves the backend (DNS can take a few seconds).
    $deadline = (Get-Date).AddMinutes(2)
    while (-not (Test-Url "$u/api/health" 10)) {
        if ((Get-Date) -gt $deadline) { Write-Step 'Warning: tunnel URL not reachable yet' 'Yellow'; break }
        Start-Sleep -Seconds 3
    }
    Write-Step "Public API URL: $u" 'Green'
    return @{ Process = $p; Url = $u }
}

function Update-Netlify([string]$u) {
    if ($SkipNetlify) { return }
    Write-Step "Updating VITE_API_URL on Netlify site '$NetlifySite' and rebuilding ..."
    & $netlify env:set VITE_API_URL $u --site $NetlifySiteId --force | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'netlify env:set failed. Run: netlify login' }
    # Windows PowerShell 5.1 drops bare double quotes in native arguments, so escape them.
    $buildData = '{\"site_id\":\"' + $NetlifySiteId + '\"}'
    & $netlify api createSiteBuild --data $buildData | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not trigger the Netlify build.' }
    Write-Step "Netlify is rebuilding; https://$NetlifySite.netlify.app uses the new backend in about 1-2 minutes" 'Green'
}

$startedBackend = $null
$tunnel = $null
try {
    if (Test-Url $health 3) { Write-Step "Backend already running on port $Port" 'Green' } else { $startedBackend = Start-Backend }
    $tunnel = Start-Tunnel
    Update-Netlify $tunnel.Url

    Write-Host ''
    Write-Step "Keep this window open. Checking the tunnel every $CheckSeconds s. Press Ctrl+C to stop." 'Yellow'
    $fails = 0
    while ($true) {
        Start-Sleep -Seconds $CheckSeconds
        if (-not (Test-Url $health 5)) {
            Write-Step 'Local backend is not answering.' 'Yellow'
            if ($startedBackend) { try { $startedBackend = Start-Backend } catch { Write-Step $_.Exception.Message 'Red' } }
            continue
        }
        $alive = $tunnel.Process -and -not $tunnel.Process.HasExited
        if ($alive -and (Test-Url "$($tunnel.Url)/api/health" 15)) { $fails = 0; continue }
        $fails++
        if ($fails -lt 3) { continue }
        Write-Step 'Tunnel lost (Cloudflare dropped it). Opening a new one ...' 'Yellow'
        if ($alive) { Stop-Process -Id $tunnel.Process.Id -Force -ErrorAction SilentlyContinue }
        try {
            $tunnel = Start-Tunnel
            Update-Netlify $tunnel.Url
            $fails = 0
        } catch {
            Write-Step "Reconnect failed: $($_.Exception.Message). Retrying in $CheckSeconds s." 'Red'
            $tunnel = @{ Process = $null; Url = $null }
            $fails = 2   # retry on the next check
        }
    }
} finally {
    if ($tunnel -and $tunnel.Process -and -not $tunnel.Process.HasExited) {
        Stop-Process -Id $tunnel.Process.Id -Force -ErrorAction SilentlyContinue
    }
    if ($startedBackend -and -not $startedBackend.HasExited) { Stop-Process -Id $startedBackend.Id -Force -ErrorAction SilentlyContinue }
    Write-Step 'Stopped.'
}
