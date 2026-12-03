@echo off
setlocal
title STARQ - Create Admin
cd /d "%~dp0backend"
echo Create (or reset) the STARQ admin login
if not defined ADMIN_PASSWORD (
  echo Set ADMIN_PASSWORD to a unique password with at least 16 characters before running this script.
  pause
  exit /b 1
)
set "AEMAIL="
set /p AEMAIL=Admin email:
call npm run create-admin -- "%AEMAIL%" "STARQ Admin"
if errorlevel 1 (
  pause
  exit /b 1
)
echo.
echo Now open the STARQ app - Sign In with this email and password - you will land on the Admin dashboard.
pause
