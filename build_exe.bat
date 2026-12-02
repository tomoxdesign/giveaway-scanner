@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Sestavuji GiveawayScanner.exe ...
py -3 -m pip install --upgrade pyinstaller
if errorlevel 1 ( echo Instalace PyInstaller selhala. & pause & exit /b 1 )
py -3 -m PyInstaller --noconfirm --clean --onefile --console --name GiveawayScanner ^
  --add-data "docs;docs" --exclude-module tkinter --icon docs/icons/app.ico ^
  app.py
if errorlevel 1 ( echo Build selhal. & pause & exit /b 1 )
echo.
echo Hotovo: dist\GiveawayScanner.exe
pause
