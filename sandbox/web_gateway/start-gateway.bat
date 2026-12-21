@echo off
setlocal enabledelayedexpansion
title Web Gateway (8790 / 8787)
cd /d "%~dp0"

set "PORT=8790"
set "ALT=8787"
set "MAX_RESTART=5"
set "RESTARTS=0"

cls
echo.
echo  ============================================================
echo    Web Gateway
echo    OpenAI-compatible proxy: chat.qwen.ai + chatglm.cn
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
for %%f in (src\main.js src\gateway.js src\config.js config.json extension\manifest.json extension\content.js) do (
  if not exist "%%f" (
    echo   [ERROR] missing file: %%f
    echo           run this file from inside the web_gateway folder.
    echo.
    pause
    exit /b 1
  )
)
echo   [OK] all required files present

rem ---------- 3. free the ports ----------
for %%P in (!PORT! !ALT!) do (
  set "BUSY="
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%%P .*LISTENING"') do (
    set "BUSY=1"
    echo   [WARN] port %%P busy ^(pid %%p^), stopping old gateway...
    taskkill /F /PID %%p >nul 2>&1
  )
  if defined BUSY (
    echo   [OK] port %%P released
  ) else (
    echo   [OK] port %%P is free
  )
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

node "src\main.js"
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
