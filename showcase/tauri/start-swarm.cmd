@echo off
setlocal
set "JARVIS_SWARM=1"
set "JARVIS_SKILL_RUNTIME=1"
tasklist /FI "IMAGENAME eq jarvis.exe" /NH | findstr /I /C:"jarvis.exe" >nul
if not errorlevel 1 (
  echo Jarvis is already running. Quit it from the tray, then run this launcher again.
  pause
  exit /b 1
)
if not exist "%~dp0src-tauri\target\debug\jarvis.exe" (
  echo Build the desktop app first with build.sh dev.
  exit /b 1
)
start "" "%~dp0src-tauri\target\debug\jarvis.exe"
