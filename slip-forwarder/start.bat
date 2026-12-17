@echo off
title Slip Forwarder
cd /d "%~dp0"
if not exist node_modules (
  echo Installing for the first time, this takes a minute...
  call npm install --omit=dev
)
echo Starting the slip forwarder. Keep this window open. Close it to stop.
echo.
call npm start
echo.
pause
