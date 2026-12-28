@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js version 20.9 or newer is required. Install Node.js, then run this file again.
  pause
  exit /b 1
)

node "%~dp0scripts\start.mjs"
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%
