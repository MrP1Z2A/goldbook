@echo off
rem Double-click to start Goldbook (the desktop app, with your TradingView inside).
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get the LTS version from https://nodejs.org & pause & exit /b 1)
if not exist node_modules\electron\dist\electron.exe (echo Installing for the first time... & call npm install || (pause & exit /b 1))
if exist node_modules\electron\dist\electron.exe (
  start "" node_modules\electron\dist\electron.exe .
  exit /b 0
)
rem Fallback: run Goldbook in your web browser.
start "" http://127.0.0.1:4848
node server.js
pause
