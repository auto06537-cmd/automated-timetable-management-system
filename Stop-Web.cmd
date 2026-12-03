@echo off
REM หยุดเฉพาะเซิร์ฟเวอร์ในเครื่องที่เปิดด้วย Open-Web.cmd.
setlocal EnableExtensions
chcp 65001 >nul
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%\scripts\local-web.ps1" -Action stop -AppDir "%APP_DIR%"
set "EXIT_CODE=%ERRORLEVEL%"
if not "%OPEN_WEB_NONINTERACTIVE%"=="1" pause
exit /b %EXIT_CODE%
