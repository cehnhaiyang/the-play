@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
title Gemini Gateway - relay.js
cd /d "%~dp0"

rem Optional first arg = port, e.g.  start-gateway.bat 8790
if not "%~1"=="" set "RELAY_PORT=%~1"

echo ============================================================
echo   Gemini Gateway (relay.js)
echo   Logs stream live in THIS window. Press Ctrl+C to stop.
echo   Port: default 8787 (auto 8788/8789/8790 if busy)
if defined RELAY_PORT echo   Requested port: %RELAY_PORT%
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install Node 18+ and add it to PATH.
    echo         https://nodejs.org/
    echo.
    pause
    exit /b 1
)
for /f "delims=" %%v in ('node -v') do set "NODEVER=%%v"
echo [INFO] Node version: !NODEVER!
echo [INFO] Starting relay.js ... ready when you see the "relay started / listening" line.
echo.

rem Run in the foreground so every console.log from relay.js shows here in real time.
node relay.js

set "EXITCODE=%errorlevel%"
echo.
echo ============================================================
echo   relay exited (code %EXITCODE%).
echo   If it exited unexpectedly, check the logs above.
echo ============================================================
echo Press any key to close this window ...
pause >nul
endlocal
