@echo off
chcp 65001 >nul
title Ink Workbench Relay
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js before starting the workbench relay.
  pause
  exit /b 1
)
if not exist "%~dp0work.cjs" (
  echo work.cjs was not found next to this script.
  pause
  exit /b 1
)
node "%~dp0work.cjs" --open
if errorlevel 1 pause
