@echo off
setlocal
cd /d "%~dp0"
echo.
echo ==========================================
echo   NIFTY Strategy Builder
echo ==========================================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found - opening the file directly. Live NSE data is unavailable;
  echo install Node 18+ and re-run for live data.
  start "" "%~dp0Nifty_Strategy_Builder.html"
  goto :eof
)
if not exist node_modules (
  echo Installing dependencies...
  call npm install --omit=dev
)
echo Starting local server on http://127.0.0.1:8765 ...
start "NIFTY server" cmd /k node Nifty_Option_Chain_Server.js
timeout /t 2 >nul
start "" "http://127.0.0.1:8765/"
