@echo off
title STARQ Install
cd /d "%~dp0"
set ADB=adb
where adb >nul 2>nul
if errorlevel 1 set ADB="%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"

echo Restarting ADB...
%ADB% kill-server
%ADB% start-server
echo.
echo ============================================================
echo  Waiting for your phone...
echo  - Unplug and plug the USB cable again
echo  - On the phone: pull down notification - USB - "File transfer"
echo  - If "Allow USB debugging?" pops up: tick "Always allow" - Allow
echo ============================================================
%ADB% wait-for-device
echo Phone found:
%ADB% devices -l
call :main > "%~dp0install_log.txt" 2>&1
type "%~dp0install_log.txt"
pause
exit /b

:main
%ADB% devices -l
echo === Port forward 3000 ===
%ADB% reverse tcp:3000 tcp:3000
echo === Installing STARQ (watch phone for Allow/Install popup) ===
%ADB% install -r -d "build\app\outputs\flutter-apk\app-debug.apk"
echo === Launching STARQ ===
%ADB% shell monkey -p com.example.starq_app -c android.intent.category.LAUNCHER 1
echo === Done ===
exit /b
