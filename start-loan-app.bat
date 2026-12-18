@echo off
setlocal EnableExtensions
title Loan Fund App Launcher
pushd "%~dp0"
set "APP_URL=http://localhost:3000"

echo.
echo Starting the Loan Fund Management app...

if not exist ".env.local" goto MISSING_ENV
where node >nul 2>&1
if errorlevel 1 goto NODE_MISSING
where npm >nul 2>&1
if errorlevel 1 goto NPM_MISSING
node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 20 || (major === 20 && minor >= 9) ? 0 : 1)" >nul 2>&1
if errorlevel 1 goto NODE_TOO_OLD

if not exist "node_modules\next\dist\bin\next" (
  echo Installing project packages (first run only)...
  call npm ci
  if errorlevel 1 goto INSTALL_FAILED
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$build = Get-Item '.next\BUILD_ID' -ErrorAction SilentlyContinue; if (-not $build) { exit 1 }; $files = Get-ChildItem -Path 'src','package.json','package-lock.json','next.config.ts','drizzle.config.ts','postcss.config.mjs','tsconfig.json' -Recurse -File -ErrorAction SilentlyContinue; if ($files | Where-Object { $_.LastWriteTime -gt $build.LastWriteTime }) { exit 1 }; exit 0" >nul 2>&1
if errorlevel 1 (
  echo Building the production app (first run or after code updates)...
  call npm run build
  if errorlevel 1 goto BUILD_FAILED
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200 -and ($r.Content | ConvertFrom-Json).ok) { exit 0 } } catch {}; exit 1" >nul 2>&1
if not errorlevel 1 (
  echo An app is already responding on port 3000. Opening it in your browser...
  goto OPEN_BROWSER
)

echo Starting the local server. Keep its console window open while using the app.
start "Loan App Server" /D "%~dp0" cmd /k "npm start"

echo Waiting for PostgreSQL and the app to become ready...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$deadline = (Get-Date).AddSeconds(90); while ((Get-Date) -lt $deadline) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200 -and ($r.Content | ConvertFrom-Json).ok) { exit 0 } } catch {}; Start-Sleep -Seconds 1 }; exit 1" >nul 2>&1
if errorlevel 1 goto START_FAILED

:OPEN_BROWSER
set "CHROME="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if defined CHROME (
  start "" "%CHROME%" --new-window "%APP_URL%"
) else (
  echo Google Chrome was not found in its standard install folders; opening the default browser instead.
  start "" "%APP_URL%"
)
echo.
echo App URL: %APP_URL%
echo Close the "Loan App Server" console window to stop the server.
popd
exit /b 0

:MISSING_ENV
echo ERROR: .env.local was not found.
echo Follow WINDOWS-11-SETUP.md to configure PostgreSQL and the required secrets first.
goto FAILED

:NODE_MISSING
echo ERROR: Node.js was not found. Install Node.js 20.9 or newer, then reopen this file.
goto FAILED

:NPM_MISSING
echo ERROR: npm was not found. Reinstall Node.js with npm enabled, then reopen this file.
goto FAILED

:NODE_TOO_OLD
echo ERROR: Node.js 20.9 or newer is required.
goto FAILED

:INSTALL_FAILED
echo ERROR: npm ci failed. Check the server console and your internet connection.
goto FAILED

:BUILD_FAILED
echo ERROR: The production build failed. Review the messages above.
goto FAILED

:START_FAILED
echo ERROR: The app did not become healthy within 90 seconds.
echo Check the "Loan App Server" console for DATABASE_URL, PostgreSQL, or port 3000 errors.
goto FAILED

:FAILED
echo.
pause
popd
exit /b 1
