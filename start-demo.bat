@echo off
cd /d "%~dp0"
if not exist "node_modules\ws\package.json" call npm install --no-audit --no-fund
node server\index.mjs
pause
