@echo off
rem Windows blocks unsigned PowerShell scripts by default; this allows only this one.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
if errorlevel 1 (
  pause
  exit /b 1
)
