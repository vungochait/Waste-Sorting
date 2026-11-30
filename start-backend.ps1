# Starts FastAPI (port from PORT in .env, default 7860; API docs at /docs)
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location "$root\backend"
& .\.venv\Scripts\python.exe run.py
