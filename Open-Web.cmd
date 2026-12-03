@echo off
REM เปิดเว็บจัดตารางสอนในเครื่องและเปิดหน้าเว็บเมื่อเซิร์ฟเวอร์พร้อม.
setlocal EnableExtensions
chcp 65001 >nul
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js not found on this machine.
  echo Please install Node.js LTS from https://nodejs.org/ then run Open-Web.cmd again.
  if not "%OPEN_WEB_NONINTERACTIVE%"=="1" pause
  exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] npm not found on this machine.
  echo Please install Node.js LTS from https://nodejs.org/ then run Open-Web.cmd again.
  if not "%OPEN_WEB_NONINTERACTIVE%"=="1" pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%\scripts\local-web.ps1" -Action start -AppDir "%APP_DIR%"
set "EXIT_CODE=%ERRORLEVEL%"
if not "%OPEN_WEB_NONINTERACTIVE%"=="1" pause
exit /b %EXIT_CODE%
