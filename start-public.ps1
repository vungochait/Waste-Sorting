# Publish the EcoAI backend running on this laptop to the Netlify site.
#   1. Starts the FastAPI backend (unless it is already answering on PORT, default 7860)
#   2. Opens a free Cloudflare quick tunnel -> public https://<random>.trycloudflare.com URL
#   3. Sets VITE_API_URL on the Netlify site to that URL and triggers a rebuild (~1-2 min)
#   4. Keeps running; press Ctrl+C to stop the tunnel (and the backend it started)
#
# Requirements: cloudflared (winget install Cloudflare.cloudflared) and the Netlify CLI
# (npm install -g netlify-cli, then: netlify login). The quick-tunnel URL changes on every run, which is why the
# script updates Netlify each time. ASCII only so Windows PowerShell 5.1 parses it.
param(
    [string]$NetlifySite = 'waste-sorting-hgcl',
    [string]$NetlifySiteId = '663120b9-d7dd-4cb4-944c-1bc481a0ef1d',
    [int]$Port = 7860,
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
function Test-Backend {
    try { Invoke-RestMethod $health -TimeoutSec 3 | Out-Null; return $true } catch { return $false }
}

$cloudflared = Find-Exe 'cloudflared' @('C:\Program Files (x86)\cloudflared\cloudflared.exe', 'C:\Program Files\cloudflared\cloudflared.exe')
$netlify = Find-Exe 'netlify.cmd' @((Join-Path $env:APPDATA 'npm\netlify.cmd'))

$startedBackend = $null
if (Test-Backend) {
    Write-Host "Backend already running on port $Port" -ForegroundColor Green
} else {
    Write-Host "Starting backend on port $Port ..." -ForegroundColor Cyan
    $env:PORT = "$Port"
    $startedBackend = Start-Process -FilePath $python -ArgumentList 'run.py' -WorkingDirectory $backend -PassThru -WindowStyle Minimized
    $deadline = (Get-Date).AddMinutes(3)
    while (-not (Test-Backend)) {
        if ((Get-Date) -gt $deadline -or $startedBackend.HasExited) { throw 'Backend did not start. Run start-backend.ps1 to see the error.' }
        Start-Sleep -Seconds 2
    }
    Write-Host 'Backend is up' -ForegroundColor Green
}

$log = Join-Path $env:TEMP ("ecoai-cloudflared-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$tunnel = $null
try {
    Write-Host 'Opening Cloudflare tunnel ...' -ForegroundColor Cyan
    $tunnel = Start-Process -FilePath $cloudflared -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://127.0.0.1:$Port", '--logfile', "`"$log`"") -PassThru -WindowStyle Hidden

    $url = $null
    $deadline = (Get-Date).AddMinutes(2)
    while (-not $url) {
        if ((Get-Date) -gt $deadline -or $tunnel.HasExited) { throw "Tunnel did not start. See $log" }
        Start-Sleep -Seconds 1
        if (Test-Path $log) {
            $m = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
            if ($m) { $url = $m.Matches[0].Value }
        }
    }
    Write-Host "Public API URL: $url" -ForegroundColor Green

    # Wait until the tunnel actually serves the backend (DNS can take a few seconds).
    $deadline = (Get-Date).AddMinutes(2)
    while ($true) {
        try { Invoke-RestMethod "$url/api/health" -TimeoutSec 10 | Out-Null; break } catch {
            if ((Get-Date) -gt $deadline) { Write-Host 'Warning: tunnel URL not reachable yet' -ForegroundColor Yellow; break }
            Start-Sleep -Seconds 3
        }
    }

    if (-not $SkipNetlify) {
        Write-Host "Updating VITE_API_URL on Netlify site '$NetlifySite' and rebuilding ..." -ForegroundColor Cyan
        & $netlify env:set VITE_API_URL $url --site $NetlifySiteId --force | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'netlify env:set failed. Run: netlify login' }
        # Windows PowerShell 5.1 drops bare double quotes in native arguments, so escape them.
        $buildData = '{\"site_id\":\"' + $NetlifySiteId + '\"}'
        & $netlify api createSiteBuild --data $buildData | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not trigger the Netlify build.' }
        Write-Host 'Netlify is rebuilding. The site uses the new backend in about 1-2 minutes:' -ForegroundColor Green
        Write-Host "  https://$NetlifySite.netlify.app"
    }

    Write-Host ''
    Write-Host 'Keep this window open. Press Ctrl+C to stop the tunnel.' -ForegroundColor Yellow
    while (-not $tunnel.HasExited) { Start-Sleep -Seconds 5 }
    Write-Host 'Tunnel stopped unexpectedly.' -ForegroundColor Red
} finally {
    if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
    if ($startedBackend -and -not $startedBackend.HasExited) { Stop-Process -Id $startedBackend.Id -Force -ErrorAction SilentlyContinue }
    Write-Host 'Stopped.'
}
