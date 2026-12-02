@echo off
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  echo Python nebyl nalezen. Pouzij GiveawayScanner.exe nebo nainstaluj Python 3.10+.
  pause
  exit /b 1
)
py -3 app.py
pause
