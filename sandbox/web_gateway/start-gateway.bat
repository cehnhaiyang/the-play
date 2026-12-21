@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
title Web Gateway (8790 / 8787)
cd /d "%~dp0"

set "PORT=8790"
set "ALT=8787"
set "MAX_RESTART=5"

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
for %%f in (src\main.js src\gateway.js src\config.js src\cli.js config.json extension\manifest.json extension\content.js) do (
  if not exist "%%f" (
    echo   [ERROR] missing file: %%f
    echo           run this file from inside the web_gateway folder.
    echo.
    pause
    exit /b 1
  )
)
echo   [OK] all required files present
echo.

rem ---------- 3. menu: 1 log level / 2 purge conversations / 3 start ----------
:menu
node "src\cli.js" menu
set "PICK=!errorlevel!"
if "!PICK!"=="3" goto :start
if "!PICK!"=="0" goto :end
echo.
echo   [ERROR] menu exited with code !PICK!
pause
goto :menu

rem ---------- 4. free the ports ----------
:start
echo.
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

rem ---------- 5. run (log stays in this window) ----------
echo.
echo  ------------------------------------------------------------
echo    Live log below. Keep this window open.
echo    Press Ctrl+C or close the window to stop the gateway.
echo  ------------------------------------------------------------
echo.
set "RESTARTS=0"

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
  goto :menu
)

echo   [ERROR] gateway crashed ^(exit code !CODE!^)
if !RESTARTS! GEQ !MAX_RESTART! (
  echo   [STOP] already restarted !RESTARTS! times, giving up.
  pause
  goto :menu
)
echo   [INFO] restarting in 3 seconds...
timeout /t 3 /nobreak >nul
goto :run

:end
echo.
pause
exit /b 0
