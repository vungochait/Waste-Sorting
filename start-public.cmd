@echo off
rem Double-click or run "start-public" from any terminal. Bypasses the PowerShell
rem execution policy that blocks .ps1 files on a default Windows install.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-public.ps1" %*
