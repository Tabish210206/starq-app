@echo off
title STARQ Backend
cd /d "%~dp0backend"
echo === STARQ backend ===
if not exist node_modules (
  echo Installing packages, first time only...
  call npm install || goto :err
)
call npx prisma generate || goto :err
echo Applying database changes...
call npx prisma migrate deploy
if errorlevel 1 (
  echo migrate deploy failed, trying prisma db push instead...
  call npx prisma db push || goto :err
)
echo Starting API on http://localhost:3000 ...
call npm run start:dev
goto :eof
:err
echo.
echo *** Backend setup failed. Copy the error above and send it to Claude. ***
pause
