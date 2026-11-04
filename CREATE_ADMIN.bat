@echo off
title STARQ - Create Admin
cd /d "%~dp0backend"
echo Create (or reset) the STARQ admin login
set /p AEMAIL=Admin email: 
set /p APASS=Admin password (min 6 chars): 
call npm run create-admin -- %AEMAIL% "%APASS%" "STARQ Admin"
echo.
echo Now open the STARQ app - Sign In with this email and password - you will land on the Admin dashboard.
pause
