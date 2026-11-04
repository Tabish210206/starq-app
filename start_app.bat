@echo off
title STARQ App (phone)
cd /d "%~dp0"
set ADB=adb
where adb >nul 2>nul
if errorlevel 1 set ADB="%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"

echo === STARQ app on phone ===
%ADB% kill-server >nul 2>nul
%ADB% start-server
echo Waiting for phone (USB: File transfer, allow USB debugging)...
%ADB% wait-for-device
set SERIAL=
for /f "skip=1 tokens=1,2" %%a in ('%ADB% devices') do if "%%b"=="device" set SERIAL=%%a
echo Phone: %SERIAL%
%ADB% reverse tcp:3000 tcp:3000

echo Waiting for backend on port 3000...
set /a tries=0
:wait
curl -s http://localhost:3000/api/v1/health >nul 2>nul
if not errorlevel 1 goto :up
set /a tries+=1
if %tries% geq 90 goto :run
timeout /t 2 /nobreak >nul
goto :wait
:up
echo Backend is up.
:run
call flutter pub get || goto :err
call flutter run -d %SERIAL%
goto :eof
:err
echo *** App build failed. Send a screenshot of this window to Claude. ***
pause
