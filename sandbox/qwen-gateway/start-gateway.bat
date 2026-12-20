@echo off
setlocal enabledelayedexpansion
title Qwen Gateway (port 8790)
cd /d "%~dp0"

set "PORT=8790"
set "MAX_RESTART=5"
set "RESTARTS=0"

cls
echo.
echo  ============================================================
echo    Qwen Gateway
echo    OpenAI-compatible proxy for chat.qwen.ai
echo  ============================================================
echo.

rem ---------- 1. Node.js ----------
where node >nul 2>&1
if errorlevel 1 (
  echo   [ERROR] Node.js not found in PATH.
  echo           Install Node 18+ from https://nodejs.org/
  echo.
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v 2^>nul') do set "NODE_VER=%%v"
echo   [OK] Node.js !NODE_VER!

rem ---------- 2. required files ----------
for %%f in (server.js config.json extension\manifest.json extension\content.js) do (
  if not exist "%%f" (
    echo   [ERROR] missing file: %%f
    echo           run this file from inside the qwen-gateway folder.
    echo.
    pause
    exit /b 1
  )
)
echo   [OK] all required files present

rem ---------- 3. free the port ----------
set "PORT_BUSY="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":!PORT! .*LISTENING"') do (
  set "PORT_BUSY=1"
  echo   [WARN] port !PORT! busy ^(pid %%p^), stopping old gateway...
  taskkill /F /PID %%p >nul 2>&1
)
if defined PORT_BUSY (
  echo   [OK] port !PORT! released
) else (
  echo   [OK] port !PORT! is free
)

rem ---------- 4. open the page ----------
echo   [OK] opening https://chat.qwen.ai/
start "" https://chat.qwen.ai/

rem ---------- 5. run (log stays in this window) ----------
echo.
echo  ------------------------------------------------------------
echo    Live log below. Keep this window open.
echo    Press Ctrl+C or close the window to stop the gateway.
echo  ------------------------------------------------------------
echo.

:run
set /a RESTARTS+=1
if !RESTARTS! GTR 1 (
  echo.
  echo   --- restart #!RESTARTS! at %date% %time% ---
  echo.
)

node server.js
set "CODE=!errorlevel!"

echo.
if !CODE! EQU 0 (
  echo   --- gateway stopped ^(exit code 0^) ---
  goto :end
)

echo   [ERROR] gateway crashed ^(exit code !CODE!^)
if !RESTARTS! GEQ !MAX_RESTART! (
  echo   [STOP] already restarted !RESTARTS! times, giving up.
  goto :end
)
echo   [INFO] restarting in 3 seconds... ^(press Ctrl+C then Y to quit^)
timeout /t 3 /nobreak >nul
goto :run

:end
echo.
echo  ============================================================
echo    Gateway stopped.
echo  ============================================================
echo.
pause
