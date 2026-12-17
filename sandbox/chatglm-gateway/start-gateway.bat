@echo off
chcp 65001 >nul
setlocal EnableExtensions

cd /d "%~dp0"

rem ============================================================
rem  Keep this file ASCII-only: after chcp 65001 cmd.exe tracks
rem  line offsets by character count and will run the tail of a
rem  multibyte line as a command.
rem  Log level is set from menu [1] and saved to config.json, so
rem  clear the inherited env var instead of letting it win.
rem  Port can be set below (CHATGLM_PORT) or in config.json.
rem ============================================================
set "CHATGLM_LOG_LEVEL="

where node >nul 2>nul
if errorlevel 1 goto :no_node

if not exist "src\main.js" goto :no_src

node "src\main.js"
set "EXITCODE=%ERRORLEVEL%"
node "tools\exit-banner.js" %EXITCODE%
pause
exit /b %EXITCODE%

:no_node
echo [ERROR] Node.js not found.
echo         Install Node.js 18 or newer: https://nodejs.org/
echo.
pause
exit /b 1

:no_src
echo [ERROR] src\main.js not found. Keep this file in the project root.
echo.
pause
exit /b 1
