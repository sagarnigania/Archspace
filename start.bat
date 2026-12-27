@echo off
title ArchSpace - Local Launcher
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ArchSpace] Node.js is not installed.
  echo Please download and install Node.js 20+ LTS from https://nodejs.org
  pause
  exit /b 1
)

node start.mjs %*
if errorlevel 1 (
  echo.
  pause
)
