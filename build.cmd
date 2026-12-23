@echo off
setlocal
title Auracover build
cd /d "%~dp0"

if not exist package.json (
  echo Extract the whole ZIP first, then run build.cmd from the extracted folder.
  pause
  exit /b 1
)
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.');process.exit(+a>22||(+a===22&&+b>=13)?0:1)"
if errorlevel 1 goto nonode

echo [1/3] Installing packages...
call npm ci --no-audit --no-fund
if errorlevel 1 goto failed

echo [2/3] Building, this downloads about 160 MB...
call npm run build
if errorlevel 1 goto unpacked

echo [3/3] Starting the installer...
start "" "dist\AuracoverSetup.exe"
echo Done. Installer: %CD%\dist\AuracoverSetup.exe
pause
exit /b 0

:unpacked
if not exist "dist\win-unpacked\Auracover.exe" goto failed
start "" "dist\win-unpacked\Auracover.exe"
echo The installer was not built, but the program runs from dist\win-unpacked.
echo Do not delete this folder.
pause
exit /b 0

:failed
echo.
echo Build failed. Copy the messages above into a new issue: https://github.com/A01L/auracover/issues
pause
exit /b 1

:nonode
echo Node.js 22.13 or newer is required. Install it, then run build.cmd again:
echo   winget install OpenJS.NodeJS.LTS
pause
exit /b 1
